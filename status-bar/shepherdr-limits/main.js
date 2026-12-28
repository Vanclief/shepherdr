import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, readTextFile, home, appHome, theme, checking, props, shared, setShared, openOverlay, closeOverlay, focused, panes, run, settings } from "herdr";

// Plan limits for Claude Code, Codex and Antigravity, one gauge per limit window
// (5h, 7d, a model's own 7d), each with the time until it resets; the tooltip
// names the window and says how old the reading is.
// - Claude: Claude Code's own get_usage answer (claude-usage.sh), so per-model
//   weekly buckets such as Fable come out separately. No prompt, no tokens.
// - Codex: the newest `rate_limits` event in ~/.codex/sessions rollout logs.
// - Antigravity: ~/.cache/herdr-limits/agy.json, written by agy-statusline.sh
//   from the quota agy hands its status line; it moves only while agy runs.
// Accounts: besides ~/.claude and ~/.codex, every ~/.claude-<name> and
// ~/.codex-<name> folder (CLAUDE_CONFIG_DIR / CODEX_HOME) is read too.
// The bar shows only the focused agent's provider, on one account; click it for
// every provider and account, and to pick another account.

const FILES_MS = 60_000;

// The layout block this bar sits in. It is resized to the bar's content, so the
// status block beside it gets the rest and an account's name is never cut off.
const BLOCK = "limits";
const PAD = 14; // the root's px
const MENU_CLOSED = "limits.menu.closed"; // shared: when the menu last closed
const CLAUDE_MS = 5 * 60_000;

// The auto-compact switch, at the bar's end: how long after an agent's answer the
// shepherdr-pane bar compacts its conversation, once it's past the model's sweet spot.
const COMPACT = [
  { minutes: 1, label: "1 Min", about: "Compact 1 minute after an answer" },
  { minutes: 5, label: "5 Min", about: "Compact 5 minutes after an answer" },
  { minutes: 0, label: "Disabled", about: "Only when the agent does it by itself" },
];
const ROSE = "#d98aa8"; // the switch while it's on
const COMPACT_MENU_CLOSED = "compact.menu.closed"; // shared: when its menu last closed
const compactMinutes = () => shared("compact.minutes") ?? 5; // as in shepherdr-pane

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

// "~/.claude-work" -> "work"; the default home ("" for Claude) -> "main".
const accountName = (dir) => (dir ? dir.replace(/^.*\/\.[a-z]+-/, "") : "main");

// Names and colors given to accounts, in accounts.json in Herdr's folder:
// { "claude": { "main": { "name": "Personal", "color": "blue" } } }, keyed by the
// account's folder name ("main" for the default one). A color is red, green,
// yellow, blue, purple or cyan from the theme, another theme color, or "#rrggbb".
const COLORS = { red: "ansi1", green: "ansi2", yellow: "ansi3", blue: "ansi4", purple: "ansi5", cyan: "ansi6" };
const readAccounts = () => readTextFile(`${appHome()}/accounts.json`).then((s) => (s ? JSON.parse(s) : {})).catch(() => ({}));
function look(t, accounts, kind, short) {
  const a = accounts?.[kind]?.[short] ?? {};
  const color = !a.color ? null : a.color.startsWith("#") ? a.color : t[COLORS[a.color] ?? a.color] ?? null;
  return { name: a.name ?? short, color };
}

const ICONS = { Claude: "icons/claude.svg", Codex: "icons/codex.svg", Antigravity: "icons/antigravity.svg" };

// Herdr's app name of each agent -> its provider here, in the menu's order.
const KINDS = { "claude-code": "claude", antigravity: "agy", codex: "codex" };

const AGY_POOLS = { gemini: "Gemini", "gemini-argon-wtu": "Argon" };
const AGY_HIDDEN = new Set(["3p"]); // third-party models, which I don't use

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
  const res = JSON.parse(line).response?.response;
  const rl = res?.rate_limits;
  if (!rl) return null;
  const all = [
    rl.five_hour && { period: "5h", used: rl.five_hour.utilization, resetsAt: isoSeconds(rl.five_hour.resets_at) },
    rl.seven_day && { period: "7d", used: rl.seven_day.utilization, resetsAt: isoSeconds(rl.seven_day.resets_at) },
  ];
  const pools = [{ name: null, windows: all }];
  for (const m of rl.model_scoped ?? []) {
    pools.push({ name: m.display_name, windows: [{ period: "7d", used: m.utilization, resetsAt: isoSeconds(m.resets_at) }] });
  }
  return { name: "Claude", plan: res.subscription_type ?? null, at: Date.now() / 1000, pools };
}

function parseCodex(line) {
  const event = JSON.parse(line);
  const rl = event.payload?.rate_limits ?? {};
  const windows = [rl.primary, rl.secondary].filter(Boolean)
    .map((w) => ({ period: minutesLabel(w.window_minutes), used: w.used_percent, resetsAt: w.resets_at ?? null }));
  return { name: "Codex", plan: rl.plan_type ?? null, at: isoSeconds(event.timestamp), pools: [{ name: null, windows }] };
}

function parseAgy(text) {
  const data = JSON.parse(text);
  const pools = new Map();
  for (const [key, b] of Object.entries(data.quota ?? {})) {
    const cut = key.lastIndexOf("-");
    if (cut < 0 || !b || typeof b.remaining_fraction !== "number") continue;
    const pool = key.slice(0, cut), period = key.slice(cut + 1);
    if (AGY_HIDDEN.has(pool)) continue;
    const name = AGY_POOLS[pool] ?? pool;
    const resetsAt = b.reset_in_seconds > 0 ? data.at + b.reset_in_seconds : null;
    if (!pools.has(name)) pools.set(name, { name, windows: [] });
    pools.get(name).windows.push({ period: period === "weekly" ? "7d" : period, used: (1 - b.remaining_fraction) * 100, resetsAt });
  }
  const order = Object.values(AGY_POOLS);
  const rank = (p) => (order.indexOf(p.name) + order.length + 1) % (order.length + 1); // unknown pools last
  return { name: "Antigravity", at: data.at ?? null, pools: [...pools.values()].sort((a, b) => rank(a) - rank(b)) };
}

const tone = (t, used) => (used >= 90 ? "#f05252" : used >= 75 ? "#f2903d" : used >= 50 ? "#e8c547" : t.foreground);
// A window whose reset time has passed is back to zero until new data arrives.
const usedNow = (w, now) => (w.resetsAt != null && w.resetsAt <= now ? 0 : w.used);
const resetsIn = (w, now) => (w.resetsAt == null ? null : w.resetsAt <= now ? "reset" : duration(w.resetsAt - now));

function windowTip(w, now) {
  const reset = resetsIn(w, now);
  return `${w.period} window ${Math.round(usedNow(w, now))}%${reset == null ? "" : reset === "reset" ? ", reset since" : `, resets in ${reset}`}`;
}

// One gauge per window (an account's 5h and 7d, a model's own 7d): the time
// until it resets, how full it is, and a tooltip naming it.
function gauges(t, provider) {
  const now = Date.now() / 1000;
  const age = provider.at ? ` — as of ${duration(now - provider.at)} ago` : "";
  return provider.pools.flatMap((pool, i) => pool.windows
    .filter((w) => typeof w?.used === "number")
    .map((w, j) => {
      const used = usedNow(w, now);
      const color = tone(t, used);
      const tip = `${[provider.name, pool.name].filter(Boolean).join(" ")}: ${windowTip(w, now)}${age}`;
      const label = [pool.name, resetsIn(w, now) ?? w.period].filter(Boolean).join(" ");
      return h_flex().id(`gauge-${i}-${j}`).gap(5).items_center().tooltip(tip)
        .child(div().text_color(t.dim).child(label))
        .child(div().w(26).h(4).rounded(2).bg(t.border)
          .child(div().w(Math.max(1, Math.min(26, (26 * used) / 100))).h(4).rounded(2).bg(color)))
        .child(div().text_color(color).child(`${Math.round(used)}%`));
    }));
}

// How much of a window has gone by (0-1): where an even pace would be. Null when
// its length or its reset isn't known.
function gone(w, now) {
  const m = /^(\d+)([hd])$/.exec(w.period);
  if (!m || w.resetsAt == null || w.resetsAt <= now) return null;
  const length = Number(m[1]) * (m[2] === "d" ? 86400 : 3600);
  return Math.min(1, Math.max(0, 1 - (w.resetsAt - now) / length));
}

// The menu's gauges, one per row, with more detail than the bar's: the window's
// name, how full it is with a tick where an even pace would be, and when it resets.
const TRACK = 110, ROW = 20; // px: the track's width, a row's height
const ACCOUNT = 32; // px: an account in the menu, without its rows
function menuGauges(t, provider) {
  const now = Date.now() / 1000;
  return provider.pools.flatMap((pool) => pool.windows
    .filter((w) => typeof w?.used === "number")
    .map((w) => {
      const used = usedNow(w, now), pace = gone(w, now), reset = resetsIn(w, now);
      const color = used >= 50 ? tone(t, used) : t.done;
      return h_flex().h(ROW).gap(8).items_center()
        .child(div().w(78).flex_none().truncate().text_color(t.muted).child([pool.name, w.period].filter(Boolean).join(" ")))
        .child(div().w(TRACK).h(4).flex_none().relative().rounded(2).bg(t.border)
          .child(div().w(Math.max(1, Math.min(TRACK, (TRACK * used) / 100))).h(4).rounded(2).bg(color))
          .when(pace != null, (el) => el.child(div().absolute().top(-3).h(10).w(2).rounded(1).bg(t.foreground)
            .left(Math.min(TRACK - 2, TRACK * pace)))))
        .child(div().w(34).flex_none().text_right().text_color(color).child(`${Math.round(used)}%`))
        .child(div().flex_1())
        .when(reset != null, (el) => el.child(h_flex().gap(4).items_center()
          .when(reset !== "reset", (row) => row.child(div().text_color(t.dim).child("resets")))
          .child(div().text_color(t.foreground).child(reset))));
    }));
}

// How many gauges a reading draws, to size the menu.
const windowCount = (provider) => provider.pools.reduce((n, p) => n + p.windows.filter((w) => typeof w?.used === "number").length, 0);

// Past this age the menu says how old a reading is: Codex's and Antigravity's only
// move while they run on this computer.
const OLD_S = 15 * 60;
function ageLabel(provider) {
  const age = provider.at ? Date.now() / 1000 - provider.at : 0;
  return age < OLD_S ? null : `${duration(age).split(" ")[0]} ago`;
}

const planLabel = (plan) => (plan ? plan[0].toUpperCase() + plan.slice(1) : null);

// The focused pane's provider, or null when it isn't an agent with limits.
function focusedKind() {
  const pane = focused()?.pane;
  return KINDS[pane && panes().find((p) => p.pane === pane)?.app] ?? null;
}

// The account shown for a provider ("" = default home); every view sees it.
const shownKey = (kind) => shared(`limits.account.${kind}`) ?? "";

export default class Limits extends View {
  init(_props, cx) {
    if (props()?.menu || props()?.compact) return; // the menus draw what they were handed
    // claude/codex: Map of account dir ("" = default home) -> reading.
    this.providers = { claude: new Map(), codex: new Map(), agy: null };
    cx.timer.every(FILES_MS, (cx) => this.refreshFiles(cx));
    cx.timer.every(CLAUDE_MS, (cx) => this.refreshClaude(cx));
    this.refreshFiles(cx);
    this.refreshClaude(cx);
    cx.timer.every(1500, (cx) => this.follow(cx));
  }

  // Sizes the block to the content's natural width. Herdr keeps the size with its
  // layout clicks (layouts/.state), not in the layout file.
  fit(width) {
    if (checking()) return;
    const want = Math.ceil(width / (Number(settings().zoom) || 1)) + 2 * PAD;
    if (Math.abs(want - (this.fitted ?? 0)) <= 1) return;
    this.fitted = want;
    run("layout.resize", { id: BLOCK, px: want });
  }

  // Shows the account of the Claude Code in the focused pane, as the shepherdr-pane
  // bar's status line hook saved it (~/.cache/herdr-agents/<terminal>.json).
  // Only when the pane or its account changes, so a pick from the menu holds
  // until then; elsewhere the bar keeps the last one.
  follow(cx) {
    const f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const term = pane?.terminal;
    if (pane?.app !== "claude-code" || !term || term.includes("/")) return;
    cx.spawn(async () => {
      const text = await readTextFile(`${home()}/.cache/herdr-agents/${term}.json`).catch(() => null);
      let dir;
      try { dir = text ? JSON.parse(text).account ?? "" : null; } catch { return; }
      if (dir == null) return;
      const short = !dir || /\/\.claude\/?$/.test(dir) ? "main" : accountName(dir.replace(/\/$/, ""));
      const key = [...this.providers.claude.keys()].find((k) => accountName(k) === short);
      if (key === undefined || `${term}|${key}` === this.followed) return;
      this.followed = `${term}|${key}`;
      if (shownKey("claude") !== key) setShared("limits.account.claude", key);
    });
  }

  // The account's name in a pill of its color, as the pane bar shows it.
  static pill(t, name, color) {
    return div().px(7).h(18).flex_none().flex().items_center().rounded(9).bg(`${color}26`)
      .text_size(11).text_color(color).child(name);
  }

  // The account's color badge with its initial, for the account menu.
  static badge(t, name, color) {
    return div().size(16).flex_none().flex().items_center().justify_center().rounded(4).bg(`${color}2e`)
      .text_size(10).font_semibold().text_color(color).child(name.slice(0, 1).toUpperCase());
  }

  // The readings, for other mods (the usage panel): { claude: { dir: reading }, codex: {...}, agy }.
  publish() {
    setShared("limits.readings", {
      claude: Object.fromEntries(this.providers.claude),
      codex: Object.fromEntries(this.providers.codex),
      agy: this.providers.agy,
    });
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
          const r = await exec(`${appHome()}/mods/shepherdr-limits/claude-usage.sh`, dir ? [dir] : [], { timeout: 40_000 });
          const claude = r.code === 0 ? parseClaude(r.stdout.trim()) : null;
          if (claude) this.providers.claude.set(dir, claude); // keep the last good answer on failure
          else console.log(`limits: claude ${accountName(dir)}: no limits read (exit ${r.code}) ${r.stderr.trim()}`);
          this.publish();
        } catch (e) {
          console.log(`limits: claude ${accountName(dir)}: ${e}`);
        }
        cx.notify();
      }
    });
  }

  refreshFiles(cx) {
    cx.spawn(async (cx) => {
      this.accounts = await readAccounts();
      cx.notify();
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
          this.publish();
        } catch (e) {
          console.log(`limits: codex: ${e}`);
        }
      }
      cx.notify();
    });
  }

  // A provider's accounts with a reading: [{ key, label, color, named, provider }].
  accountsOf(t, kind) {
    const agy = this.providers.agy;
    const readings = kind === "agy" ? new Map(agy ? [["", agy]] : []) : this.providers[kind];
    return [...readings.keys()].sort().map((key) => {
      const short = accountName(key);
      const { name, color } = look(t, this.accounts, kind, short);
      return { key, label: name, color: color ?? t.muted, named: Boolean(this.accounts?.[kind]?.[short]), provider: readings.get(key) };
    });
  }

  render() {
    const t = theme();
    const menu = props()?.menu;
    if (menu) return this.accountMenu(t, menu);
    if (props()?.compact) return this.compactMenu(t);

    const groups = Object.values(KINDS).map((kind) => {
      const accounts = this.accountsOf(t, kind);
      return { kind, accounts, shown: accounts.find((a) => a.key === shownKey(kind)) ?? accounts[0] };
    }).filter((g) => g.shown);
    // In a pane without limits (a shell), the last agent's stay.
    this.kind = focusedKind() ?? this.kind ?? groups[0]?.kind;
    const group = groups.find((g) => g.kind === this.kind);

    const content = h_flex().id("content").flex_none().gap(9).items_center();
    if (group) {
      const { accounts, shown } = group;
      content.child(h_flex().gap(4).items_center()
        .child(image(ICONS[shown.provider.name]).w(14).h(14).flex_none())
        // Its account, when there are several or accounts.json names it.
        .when(accounts.length > 1 || shown.named, (el) => el.child(Limits.pill(t, shown.label, shown.color))))
        .children(gauges(t, shown.provider));
    } else {
      content.child(div().text_color(t.dim).child("no limits yet"));
    }
    if (groups.length) {
      content.px(6).h(20).rounded(5).cursor_pointer().hover((el) => el.bg(t.hover))
        .on_mouse_down("left", (event) => { this.press = { at: Date.now(), bounds: event.bounds }; })
        .on_click(() => { if (!this.pressClosedMenu(MENU_CLOSED)) this.openAccountMenu(groups); })
        .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.dim));
    }
    return h_flex().id("root").size_full().px(PAD).items_center().justify_end()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8)
      .child(h_flex().id("fit").flex_none().gap(6).items_center()
        .on_size_change((size) => this.fit(size.width))
        .child(content)
        .child(this.compactPill(t)));
  }

  // The auto-compact switch, in a pill of its color while it's on.
  compactPill(t) {
    const minutes = compactMinutes(), on = minutes > 0;
    const tip = on ? `Agents past their sweet spot get /compact ${minutes} min after an answer` : "Auto-compact after an answer is off";
    return h_flex().id("compact").gap(5).px(7).h(20).rounded(10).items_center().cursor_pointer()
      .when(on, (el) => el.bg(`${ROSE}1f`)).text_color(on ? ROSE : t.muted)
      .hover((el) => el.bg(on ? `${ROSE}33` : t.hover))
      .tooltip(tip)
      .on_mouse_down("left", (event) => { this.press = { at: Date.now(), bounds: event.bounds }; })
      .on_click(() => { if (!this.pressClosedMenu(COMPACT_MENU_CLOSED)) this.openMenu({ compact: true }, 300, 206); })
      .child(svg("mods/shepherdr-limits/compact.svg").size(13))
      .child(on ? `${minutes} Min` : "Off");
  }

  // A menu notes when it closes, for pressClosedMenu.
  async close() {
    if (props()?.menu) setShared(MENU_CLOSED, Date.now());
    if (props()?.compact) setShared(COMPACT_MENU_CLOSED, Date.now());
  }

  // Whether the press of this click closed the open menu (Herdr closes a popup on
  // any press outside it): then the click is done, and doesn't open it again. The
  // 100 ms are for the menu closing just before the bar hears of the press.
  pressClosedMenu(closed) {
    return this.press != null && (shared(closed) ?? 0) >= this.press.at - 100;
  }

  openAccountMenu(groups) {
    const accounts = groups.flatMap((g) => g.accounts);
    const windows = accounts.reduce((n, a) => n + windowCount(a.provider), 0);
    const height = 10 + groups.length * 26 + accounts.length * ACCOUNT + windows * ROW;
    this.openMenu({ menu: groups.map((g) => ({ kind: g.kind, current: g.shown.key, accounts: g.accounts })) }, 380, height);
  }

  // Opens a menu right above what was clicked, their right edges in line, so the
  // bar stays in view.
  openMenu(menu, width, height) {
    const zoom = Number(settings().zoom) || 1, b = this.press?.bounds; // a click has no position itself
    openOverlay({
      mod: "shepherdr-limits", kind: "popup", width, height,
      at: b ? { x: b.x + b.width - width * zoom, y: b.y - height * zoom - 10 } : "pointer",
      props: menu,
    });
  }

  // The auto-compact menu: each choice, the current one checked (as the cup's menu
  // in shepherdr-status).
  compactMenu(t) {
    return v_flex().size_full().p(6).gap(2).bg(t.popover)
      .child(h_flex().px(8).pt(4).pb(6).items_center().text_size(11).font_medium().text_color(t.dim)
        .child("Compact agents past their sweet spot"))
      .children(COMPACT.map(({ minutes, label, about }) => {
        const current = minutes === compactMinutes();
        const tint = minutes ? ROSE : t.muted;
        return h_flex()
          .id(`compact-${minutes}`).h(50).px(8).gap(10).items_center().rounded(8).cursor_pointer()
          .when(current, (el) => el.bg(t.selected))
          .hover((el) => el.bg(t.hover))
          .on_click(() => {
            setShared("compact.minutes", minutes);
            closeOverlay(props().overlay);
          })
          .child(div().size(30).flex_none().flex().items_center().justify_center().rounded(7)
            .bg(`${tint}1f`).text_color(tint)
            .child(svg("mods/shepherdr-limits/compact.svg").size(15)))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().text_size(12.8).font_medium().text_color(t.foreground).child(label))
            .child(div().text_size(11.2).truncate().text_color(t.dim).child(about)))
          .when(current, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).flex_none().text_color(t.foreground)));
      }));
  }

  // The popup the bar opens: every provider's accounts, each with its plan and
  // gauges. With several accounts, a click picks the one the bar shows.
  accountMenu(t, groups) {
    return v_flex().w_full().p(5).bg(t.popover).text_size(11.8)
      .children(groups.map(({ kind, current, accounts }) => v_flex()
        .child(h_flex().h(26).px(8).gap(6).items_center().text_size(11).text_color(t.dim)
          .child(image(ICONS[accounts[0].provider.name]).w(13).h(13).flex_none())
          .child(accounts[0].provider.name))
        .children(accounts.map(({ key, label, color, provider }) => v_flex()
          .id(`pick-${kind}-${key || "main"}`).h(ACCOUNT + windowCount(provider) * ROW).px(8).gap(4).justify_center().rounded(7)
          .when(accounts.length > 1, (el) => el.cursor_pointer().hover((h) => h.bg(t.hover))
            .when(key === current, (sel) => sel.bg(t.selected))
            .on_click(() => {
              setShared(`limits.account.${kind}`, key);
              closeOverlay(props().overlay);
            }))
          .child(h_flex().gap(6).items_center()
            .child(Limits.badge(t, label, color))
            .child(div().text_size(12.8).text_color(t.foreground).child(label))
            .when(Boolean(provider.plan), (el) => el.child(div().text_color(t.dim).child(planLabel(provider.plan))))
            .child(div().flex_1())
            .when(ageLabel(provider) != null, (el) => el.child(div().text_color(t.dim).child(ageLabel(provider))))
            .when(accounts.length > 1 && key === current, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).text_color(t.foreground))))
          .child(v_flex().children(menuGauges(t, provider)))))));
  }
}
