import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, readTextFile, home, appHome, theme, checking } from "herdr";

// Plan limits for Claude Code, Codex and Antigravity, one gauge per quota pool.
// A pool's gauge shows its tightest window (the one that runs out first); the
// tooltip lists every window with its reset time and how old the reading is.
// - Claude: Claude Code's own get_usage answer (claude-usage.sh), so per-model
//   weekly buckets such as Fable come out separately. No prompt, no tokens.
// - Codex: the newest `rate_limits` event in ~/.codex/sessions rollout logs.
// - Antigravity: ~/.cache/herdr-limits/agy.json, written by agy-statusline.sh
//   from the quota agy hands its status line; it moves only while agy runs.
// Accounts: besides ~/.claude and ~/.codex, every ~/.claude-<name> and
// ~/.codex-<name> folder (CLAUDE_CONFIG_DIR / CODEX_HOME) is read too. The bar
// shows one account per provider; click the provider name to switch.

const FILES_MS = 60_000;
const CLAUDE_MS = 5 * 60_000;

// One line per Codex home: "<home>\t<event>". Newest rollouts first; the
// first one carrying a rate_limits object wins.
const CODEX_SCRIPT = `
for h in "$HOME/.codex" "$HOME"/.codex-*; do
  [ -d "$h/sessions" ] || continue
  find "$h/sessions" -name 'rollout-*.jsonl' -mtime -8 -print0 2>/dev/null \\
    | xargs -0 ls -t 2>/dev/null | head -5 | while IFS= read -r f; do
      line=$(grep '"rate_limits":{' "$f" | tail -1)
      if [ -n "$line" ]; then printf '%s\\t%s\\n' "$h" "$line"; break; fi
    done
done`;

// Extra Claude accounts: ~/.claude-<name> folders that hold a login file.
const CLAUDE_ACCOUNTS_SCRIPT = `for h in "$HOME"/.claude-*; do [ -f "$h/.claude.json" ] && printf '%s\\n' "$h"; done; true`;

// "~/.claude-oz" -> "oz"; the default home ("" for Claude) -> "main".
const accountName = (dir) => (dir ? dir.replace(/^.*\/\.[a-z]+-/, "") : "main");

const AGY_POOLS = { gemini: "Gemini", "3p": "3P", "gemini-argon-wtu": "Argon" };
const AGY_POOL_TIPS = { "3P": "third-party models" };

const isoSeconds = (s) => (s ? Date.parse(s) / 1000 : null);

function minutesLabel(minutes) {
  if (!minutes) return "?";
  return minutes < 1440 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

function duration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function parseClaude(line) {
  const rl = JSON.parse(line).response?.response?.rate_limits;
  if (!rl) return null;
  const all = [
    rl.five_hour && { period: "5h", used: rl.five_hour.utilization, resetsAt: isoSeconds(rl.five_hour.resets_at) },
    rl.seven_day && { period: "7d", used: rl.seven_day.utilization, resetsAt: isoSeconds(rl.seven_day.resets_at) },
  ];
  const pools = [{ name: null, windows: all }];
  for (const m of rl.model_scoped ?? []) {
    pools.push({ name: m.display_name, windows: [{ period: "7d", used: m.utilization, resetsAt: isoSeconds(m.resets_at) }] });
  }
  return { name: "Claude", at: Date.now() / 1000, pools };
}

function parseCodex(line) {
  const event = JSON.parse(line);
  const rl = event.payload?.rate_limits ?? {};
  const windows = [rl.primary, rl.secondary].filter(Boolean)
    .map((w) => ({ period: minutesLabel(w.window_minutes), used: w.used_percent, resetsAt: w.resets_at ?? null }));
  return { name: "Codex", at: isoSeconds(event.timestamp), pools: [{ name: null, windows }] };
}

function parseAgy(text) {
  const data = JSON.parse(text);
  const pools = new Map();
  for (const [key, b] of Object.entries(data.quota ?? {})) {
    const cut = key.lastIndexOf("-");
    if (cut < 0 || !b || typeof b.remaining_fraction !== "number") continue;
    const pool = key.slice(0, cut), period = key.slice(cut + 1);
    const name = AGY_POOLS[pool] ?? pool;
    const resetsAt = b.reset_in_seconds > 0 ? data.at + b.reset_in_seconds : null;
    if (!pools.has(name)) pools.set(name, { name, tip: AGY_POOL_TIPS[name], windows: [] });
    pools.get(name).windows.push({ period: period === "weekly" ? "7d" : period, used: (1 - b.remaining_fraction) * 100, resetsAt });
  }
  const order = Object.values(AGY_POOLS);
  const rank = (p) => (order.indexOf(p.name) + order.length + 1) % (order.length + 1); // unknown pools last
  return { name: "Antigravity", at: data.at ?? null, pools: [...pools.values()].sort((a, b) => rank(a) - rank(b)) };
}

export default class Limits extends View {
  init(_props, cx) {
    // claude/codex: Map of account dir ("" = default home) -> reading.
    this.providers = { claude: new Map(), codex: new Map(), agy: null };
    cx.timer.every(FILES_MS, (cx) => this.refreshFiles(cx));
    cx.timer.every(CLAUDE_MS, (cx) => this.refreshClaude(cx));
    this.refreshFiles(cx);
    this.refreshClaude(cx);
  }

  refreshClaude(cx) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      let dirs = [""];
      try {
        const r = await exec("/bin/sh", ["-c", CLAUDE_ACCOUNTS_SCRIPT], { timeout: 5_000 });
        dirs = dirs.concat(r.stdout.split("\n").filter(Boolean));
      } catch (e) {
        console.log(`limits: claude accounts: ${e}`);
      }
      for (const dir of dirs) {
        try {
          const r = await exec(`${appHome()}/mods/limits/claude-usage.sh`, dir ? [dir] : [], { timeout: 40_000 });
          const claude = r.code === 0 ? parseClaude(r.stdout.trim()) : null;
          if (claude) this.providers.claude.set(dir, claude); // keep the last good answer on failure
        } catch (e) {
          console.log(`limits: claude ${accountName(dir)}: ${e}`);
        }
        cx.notify();
      }
    });
  }

  // Which account each provider shows; kept across restarts.
  shown(kind) {
    return localStorage.getItem(`account.${kind}`) ?? "";
  }

  show(kind, dir) {
    localStorage.setItem(`account.${kind}`, dir);
  }

  refreshFiles(cx) {
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(`${home()}/.cache/herdr-limits/agy.json`);
        this.providers.agy = text ? parseAgy(text) : null;
      } catch (e) {
        console.log(`limits: agy: ${e}`);
      }
      if (!checking()) {
        try {
          const r = await exec("/bin/sh", ["-c", CODEX_SCRIPT], { timeout: 10_000 });
          const codex = new Map();
          for (const row of r.stdout.split("\n").filter(Boolean)) {
            const tab = row.indexOf("\t");
            const dir = row.slice(0, tab);
            codex.set(dir === `${home()}/.codex` ? "" : dir, parseCodex(row.slice(tab + 1)));
          }
          this.providers.codex = codex;
        } catch (e) {
          console.log(`limits: codex: ${e}`);
        }
      }
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const now = Date.now() / 1000;
    const tone = (used) => (used >= 90 ? "#f05252" : used >= 75 ? "#f2903d" : used >= 50 ? "#e8c547" : t.foreground);
    // A window whose reset time has passed is back to zero until new data arrives.
    const usedNow = (w) => (w.resetsAt != null && w.resetsAt <= now ? 0 : w.used);

    const resetsIn = (w) => (w.resetsAt == null ? null : w.resetsAt <= now ? "reset" : duration(w.resetsAt - now));

    const windowTip = (w) => {
      const reset = resetsIn(w);
      return `${w.period} window ${Math.round(usedNow(w))}%${reset == null ? "" : reset === "reset" ? ", reset since" : `, resets in ${reset}`}`;
    };

    const gauge = (provider, pool, i) => {
      const windows = pool.windows.filter((w) => typeof w?.used === "number");
      if (!windows.length) return null;
      const tight = windows.reduce((a, b) => (usedNow(b) > usedNow(a) ? b : a));
      const used = usedNow(tight);
      const color = tone(used);
      const title = [provider.name, pool.name, pool.tip && `(${pool.tip})`].filter(Boolean).join(" ");
      const tip = [`${title}: ${windows.map(windowTip).join(" · ")}`, provider.at ? `as of ${duration(now - provider.at)} ago` : null]
        .filter(Boolean).join(" — ");
      const label = [pool.name, resetsIn(tight) ?? tight.period].filter(Boolean).join(" ");
      return h_flex().id(`${provider.name}-${i}`).gap(5).items_center().tooltip(tip)
        .child(div().text_color(t.dim).child(label))
        .child(div().w(26).h(4).rounded(2).bg(t.border)
          .child(div().w(Math.max(1, Math.min(26, (26 * used) / 100))).h(4).rounded(2).bg(color)))
        .child(div().text_color(color).child(`${Math.round(used)}%`));
    };

    const group = (provider, header = div().text_color(t.muted).child(provider.name)) => {
      const gauges = provider.pools.map((pool, i) => gauge(provider, pool, i)).filter(Boolean);
      return gauges.length ? h_flex().gap(9).items_center().child(header).children(gauges) : null;
    };

    // One account per provider; with several, the name shows which and switches on click.
    const accountGroup = (kind) => {
      const keys = [...this.providers[kind].keys()].sort();
      if (!keys.length) return null;
      const key = keys.includes(this.shown(kind)) ? this.shown(kind) : keys[0];
      const provider = this.providers[kind].get(key);
      if (keys.length === 1) return group(provider);
      const next = keys[(keys.indexOf(key) + 1) % keys.length];
      const header = h_flex().id(`account-${kind}`).gap(4).items_center().cursor_pointer()
        .tooltip(`${provider.name} account ${keys.indexOf(key) + 1} of ${keys.length}. Click for ${accountName(next)}.`)
        .on_click((_e, cx) => { this.show(kind, next); cx.notify(); })
        .child(div().text_color(t.muted).child(provider.name))
        .child(div().text_color(t.dim).child(`${accountName(key)} ⇄`));
      return group(provider, header);
    };

    const groups = [accountGroup("claude"), accountGroup("codex"), this.providers.agy && group(this.providers.agy)].filter(Boolean);
    return h_flex().id("root").size_full().px(14).gap(18).items_center().justify_end()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8)
      .when(groups.length === 0, (el) => el.child(div().text_color(t.dim).child("no limits yet")))
      .children(groups);
  }
}
