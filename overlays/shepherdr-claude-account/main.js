// Switches the focused Claude Code to another account and back into the same
// conversation. Each account is a config folder (~/.claude, ~/.claude-<name>);
// share.sh links their conversations, so any account can resume any of them.
// Picking one ends Claude Code in that pane and types
// `env CLAUDE_CONFIG_DIR=<folder> claude <same flags> --resume <conversation>`
// into the shell it ran in. The limits bar follows to the same account.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, hc, readTextFile, home, appHome, theme, props, closeOverlay, focused, setShared, checking } from "herdr";

const ACCOUNTS_SCRIPT = `for h in "$HOME"/.claude-*; do [ -f "$h/.claude.json" ] && printf '%s\\n' "$h"; done; true`;
const accountName = (dir) => (dir ? dir.replace(/^.*\/\.claude-/, "") : "main");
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
const folder = (dir) => dir || `${home()}/.claude`;
// The default account keeps its settings beside the folder, in ~/.claude.json.
const settingsFile = (dir) => (dir ? `${dir}/.claude.json` : `${home()}/.claude.json`);
const PLANS = { claude_max: "Max", claude_team: "Team", claude_pro: "Pro", claude_enterprise: "Enterprise" };
const planName = (a) => a.planDisplayName ?? PLANS[a.organizationType] ?? null;
const TINTS = ["accent", "ansi5", "ansi6", "ansi3", "ansi2", "ansi1"];
const quote = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

// Flags that pick a conversation (the new command sets its own) and flags
// that take no value; any other flag takes the next word. A bare word is the
// prompt it started with, which must not be sent again.
const DROP = new Set(["--continue", "-c", "--fork-session", "--resume", "-r", "--session-id"]);
const NO_VALUE = new Set(["--continue", "-c", "--fork-session", "--verbose", "--debug", "-d", "--ide", "--chrome", "--no-chrome",
  "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--strict-mcp-config", "--mcp-debug"]);
const keptFlags = (argv) => {
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) continue; // the starting prompt
    const name = a.split("=")[0];
    const hasValue = !a.includes("=") && !NO_VALUE.has(name) && i + 1 < argv.length && !argv[i + 1].startsWith("-");
    // --resume may come bare (it opens a picker): only take a value that looks like a conversation id.
    const value = hasValue && (name === "--resume" || name === "-r") && !/^[0-9a-f-]{36}$/.test(argv[i + 1]) ? null : hasValue ? argv[i + 1] : null;
    if (value !== null) i++;
    if (DROP.has(name)) continue;
    out.push(a);
    if (value !== null) out.push(value);
  }
  return out;
};

// Each step of a switch goes to ~/.cache/herdr-claude-account.log.
const log = (msg) => exec("/bin/sh", ["-c", 'mkdir -p "$HOME/.cache" && printf "%s %s\\n" "$(date +%T)" "$1" >> "$HOME/.cache/herdr-claude-account.log"', "sh", msg]).catch(() => {});

const readJson = async (path) => {
  try {
    const text = await readTextFile(path);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

export default class ClaudeAccount extends View {
  init(_props, cx) {
    this.terminal = focused()?.terminal ?? null;
    this.overlay = props()?.overlay;
    this.accounts = null; // [{ dir, email }]
    this.claude = null; // { pid, argv, dir, sessionId, working }
    this.note = null;
    this.error = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.handle.focus());
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        this.looks = await readAccounts();
        await this.load();
        const c = this.claude;
        await log(`${this.terminal}: opened; claude ${c.pid} on ${c.dir === null ? "an unknown account" : accountName(c.dir)}, conversation ${c.sessionId ?? "unknown"}`);
      } catch (e) {
        this.note = String(e.message ?? e);
        this.error = true;
        await log(`${this.terminal ?? "no terminal"}: ${this.note}`);
      }
      cx.notify();
    });
  }

  async load() {
    if (!this.terminal) throw new Error("Focus a pane running Claude Code first.");
    if (this.terminal.includes("/")) throw new Error("Only Claude Code on this computer can switch accounts.");

    const r = await exec("/bin/sh", ["-c", ACCOUNTS_SCRIPT]);
    const dirs = ["", ...r.stdout.split("\n").filter(Boolean)];
    this.accounts = await Promise.all(dirs.map(async (dir) => {
      const conf = await readJson(settingsFile(dir));
      const a = conf?.oauthAccount ?? {};
      return { dir, email: a.emailAddress ?? null, plan: planName(a), org: /'s Organization$/.test(a.organizationName ?? "") ? null : a.organizationName ?? null };
    }));

    const got = await hc(["get", this.terminal, "--json"]);
    if (got.code !== 0) throw new Error(got.stderr.trim() || "Couldn't read the focused terminal.");
    const info = JSON.parse(got.stdout);
    const fg = info.foreground;
    if (!fg || !/(^|\/)claude$/.test(fg.argv?.[0] ?? "")) throw new Error("The focused pane isn't running Claude Code.");
    if (fg.pid === info.pid) throw new Error("This Claude Code has no shell behind it to restart in.");

    // Claude Code writes sessions/<pid>.json into the folder of the account it runs on.
    let found = null;
    for (const { dir } of this.accounts) {
      const s = await readJson(`${folder(dir)}/sessions/${fg.pid}.json`);
      if (s) { found = { dir, sessionId: s.sessionId ?? null }; break; }
    }
    // A conversation is saved only once its first message is sent: before that
    // there is nothing to resume, so the other account starts a new one.
    const sessionId = found?.sessionId ?? null;
    const saved = sessionId && (await exec("/bin/sh", ["-c", 'ls "$1"/projects/*/"$2".jsonl >/dev/null 2>&1', "sh",
      folder(found.dir), sessionId])).code === 0;
    this.claude = {
      pid: fg.pid,
      argv: fg.argv,
      dir: found?.dir ?? null,
      sessionId,
      fresh: Boolean(sessionId) && !saved,
      working: info.status?.state === "working",
    };
  }

  async switchTo(dir, cx) {
    const { pid, argv, sessionId, fresh } = this.claude;
    const env = dir ? `env CLAUDE_CONFIG_DIR=${quote(dir)}` : "env -u CLAUDE_CONFIG_DIR";
    const pick = fresh ? [] : sessionId ? ["--resume", sessionId] : ["--continue"];
    const command = [env, "claude", ...keptFlags(argv), ...pick].map((a, i) => (i === 0 ? a : quote(a))).join(" ");

    // End Claude Code and wait (up to 5s) until it's gone, so only one writes the conversation.
    await log(`${this.terminal}: ending claude ${pid} to switch to ${accountName(dir)}`);
    const end = await exec("/bin/sh", ["-c", `kill -TERM ${pid}; for i in $(seq 50); do kill -0 ${pid} 2>/dev/null || exit 0; sleep 0.1; done; exit 1`]);
    if (end.code !== 0) throw new Error("Claude Code didn't exit; nothing was switched.");
    await log(`${this.terminal}: typing ${command}`);
    setShared("limits.account.claude", dir);
    // hc send can stay open after it has typed, so wait only long enough to catch an error.
    const sent = await Promise.race([hc(["send", this.terminal, command]), cx.sleep(1500).then(() => null)]);
    if (sent && sent.code !== 0) throw new Error(sent.stderr.trim() || "Couldn't type into the terminal.");
  }

  pick(dir, cx) {
    if (!this.claude || dir === this.claude.dir || this.busy) return closeOverlay(this.overlay);
    this.busy = dir;
    this.error = false;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await this.switchTo(dir, cx);
        await log(`${this.terminal}: switched to ${accountName(dir)}`);
        closeOverlay(this.overlay);
      } catch (e) {
        this.note = String(e.message ?? e);
        this.error = true;
        await log(`${this.terminal}: failed: ${this.note}`);
        this.busy = false;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const accounts = this.accounts ?? [];
    const current = this.claude?.dir ?? null;
    const ready = Boolean(this.claude);

    const key = (text) => div().px(5).h(18).flex().items_center().rounded(4).border_1().border_color(t.border)
      .text_size(10.5).text_color(t.dim).child(text);
    const pill = (text, color) => div().px(7).h(18).flex().items_center().rounded(9).bg(`${color}26`)
      .text_size(10.5).text_color(color).child(text);

    const row = ({ dir, email, plan, org }, i) => {
      const account = look(t, this.looks, "claude", accountName(dir));
      const tint = account.color ?? t[TINTS[i % TINTS.length]] ?? t.accent;
      const name = account.name;
      const inUse = dir === current;
      return h_flex().id(`account-${name}`).h(52).px(10).gap(11).items_center().rounded(9)
        .when(ready && !inUse && !this.busy, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
        .when(inUse, (el) => el.bg(t.selected))
        .on_click((_e, cx) => this.pick(dir, cx))
        .child(div().size(30).flex_none().flex().items_center().justify_center().rounded(8).bg(`${tint}2e`)
          .text_size(13.5).font_semibold().text_color(tint).child(name.slice(0, 1).toUpperCase()))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().gap(7).items_center()
            .child(div().text_size(13).font_semibold().text_color(t.foreground).child(name))
            .when(Boolean(plan), (el) => el.child(div().text_size(10.5).text_color(t.dim).child(plan))))
          .child(div().truncate().text_size(11.5).text_color(t.muted).child([org, email].filter(Boolean).join(" · ") || " ")))
        .child(this.busy === dir ? pill("Switching…", t.working)
          : inUse ? pill("In use", t.accent)
          : i < 9 ? key(String(i + 1)) : div());
    };

    return v_flex().id("claude-account").track_focus(this.handle).size_full().p(6).bg(t.popover)
      .on_key_down((e, cx) => {
        const n = Number(e.key_char ?? e.key);
        if (Number.isInteger(n) && n >= 1 && n <= accounts.length) {
          cx.stop_propagation();
          this.pick(accounts[n - 1].dir, cx);
        }
      })
      .child(v_flex().px(10).pt(6).pb(8).gap(2)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Claude account"))
        .child(div().text_size(11.5).text_color(t.dim).child("Carry on this conversation on another account")))
      .when(!this.accounts && !this.error, (el) => el.child(div().px(10).py(8).text_color(t.dim).child("…")))
      .children(accounts.map(row))
      .child(div().flex_1())
      .child(h_flex().px(10).pt(6).pb(4).gap(6).items_center().border_t_1().border_color(t.border).text_size(11)
        .when(Boolean(this.note), (el) => el.child(div().text_color(this.error ? t.blocked : t.dim).child(this.note)))
        .when(!this.note && this.claude?.working, (el) => el.child(div().text_color(t.working).child("Claude is working: switching stops this reply")))
        .when(!this.note && ready && !this.claude.working && !this.claude.sessionId, (el) => el.child(div().text_color(t.dim).child("Conversation not found: continues the folder's latest")))
        .when(!this.note && ready && !this.claude.working && this.claude.fresh, (el) => el.child(div().text_color(t.dim).child("Nothing sent yet: starts a new conversation")))
        .when(!this.note && ready && !this.claude.working && Boolean(this.claude.sessionId) && !this.claude.fresh, (el) => el
          .child(key(`1–${Math.min(accounts.length, 9)}`)).child(div().text_color(t.dim).child("pick"))
          .child(div().w(6)).child(key("esc")).child(div().text_color(t.dim).child("close"))));
  }
}
