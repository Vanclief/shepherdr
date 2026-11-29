// Switches the focused Claude Code to another account and back into the same
// conversation. Each account is a config folder (~/.claude, ~/.claude-<name>);
// share.sh links their conversations, so any account can resume any of them.
// Picking one ends Claude Code in that pane and types
// `env CLAUDE_CONFIG_DIR=<folder> claude <same flags> --resume <conversation>`
// into the shell it ran in. The limits bar follows to the same account.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, hc, readTextFile, home, theme, props, closeOverlay, focused, setShared, checking } from "herdr";

const ACCOUNTS_SCRIPT = `for h in "$HOME"/.claude-*; do [ -f "$h/.claude.json" ] && printf '%s\\n' "$h"; done; true`;
const accountName = (dir) => (dir ? dir.replace(/^.*\/\.claude-/, "") : "main");
const folder = (dir) => dir || `${home()}/.claude`;
// The default account keeps its settings beside the folder, in ~/.claude.json.
const settingsFile = (dir) => (dir ? `${dir}/.claude.json` : `${home()}/.claude.json`);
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
    this.accounts = null; // [{ dir, email }]
    this.claude = null; // { pid, argv, dir, sessionId, working }
    this.note = null;
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        await this.load();
      } catch (e) {
        this.note = String(e.message ?? e);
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
      return { dir, email: conf?.oauthAccount?.emailAddress ?? null };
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
    this.claude = {
      pid: fg.pid,
      argv: fg.argv,
      dir: found?.dir ?? null,
      sessionId: found?.sessionId ?? null,
      working: info.status?.state === "working",
    };
  }

  async switchTo(dir) {
    const { pid, argv, sessionId } = this.claude;
    const env = dir ? `env CLAUDE_CONFIG_DIR=${quote(dir)}` : "env -u CLAUDE_CONFIG_DIR";
    const pick = sessionId ? ["--resume", sessionId] : ["--continue"];
    const command = [env, "claude", ...keptFlags(argv), ...pick].map((a, i) => (i === 0 ? a : quote(a))).join(" ");

    // End Claude Code and wait (up to 5s) until it's gone, so only one writes the conversation.
    const end = await exec("/bin/sh", ["-c", `kill -TERM ${pid}; for i in $(seq 50); do kill -0 ${pid} 2>/dev/null || exit 0; sleep 0.1; done; exit 1`]);
    if (end.code !== 0) throw new Error("Claude Code didn't exit; nothing was switched.");
    const sent = await hc(["send", this.terminal, command]);
    if (sent.code !== 0) throw new Error(sent.stderr.trim() || "Couldn't type into the terminal.");
    setShared("limits.account.claude", dir);
  }

  render(cx) {
    const t = theme();
    const root = v_flex().size_full().p(5).bg(t.popover).text_size(11.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Switch Claude account, same conversation"));
    if (this.note) return root.child(div().px(8).py(6).text_color(t.muted).child(this.note));
    if (!this.accounts || !this.claude) return root.child(div().px(8).py(6).text_color(t.dim).child("…"));

    const current = this.claude.dir;
    return root
      .children(this.accounts.map(({ dir, email }) => h_flex()
        .id(`account-${accountName(dir)}`).h(44).px(8).gap(8).items_center().rounded(7).cursor_pointer()
        .when(dir === current, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          if (dir === current || this.busy) return closeOverlay(props().overlay);
          this.busy = true;
          this.note = `Switching to ${accountName(dir)}…`;
          cx.notify();
          cx.spawn(async (cx) => {
            try {
              await this.switchTo(dir);
              closeOverlay(props().overlay);
            } catch (e) {
              this.note = String(e.message ?? e);
              this.busy = false;
              cx.notify();
            }
          });
        })
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(12.8).text_color(t.foreground).child(accountName(dir)))
          .when(Boolean(email), (el) => el.child(div().text_color(t.dim).child(email))))
        .when(dir === current, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).text_color(t.foreground)))))
      .when(this.claude.working, (el) => el.child(div().px(8).pt(6).text_color(t.dim).child("Claude is working: switching stops this turn.")))
      .when(!this.claude.sessionId, (el) => el.child(div().px(8).pt(6).text_color(t.dim).child("Conversation not found: the new account continues the folder's latest one.")));
  }
}
