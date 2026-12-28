// Herdr's pane bar (`pane`) with the agent's model, effort and context left on
// the right (and the account, for Claude Code), for panes running Claude Code,
// Antigravity, pi or Codex, here or on another machine. Claude Code and
// Antigravity hand them to statusline.sh from their status line command, and pi
// to the pi-herdr.ts extension; both keep them in
// ~/.cache/herdr-agents/<terminal>.json. Codex is read from the session log it
// has open. Put the bar at the bottom with "position": "bottom" in the layout's
// pane header.
// Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, shared, panes, props, run, theme, home, appHome, layout, readTextFile, watchFolder, checking, exec, hc } from "herdr";
import { CodexSession, codexLeft } from "./codex.js";
import { AutoCompact, compacts } from "./compact.js";
import { contextLevel, contextLimit, sweetSpot } from "./context.js";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// ~/.claude-work is "work"; ~/.claude (or no CLAUDE_CONFIG_DIR) is "main", as in the usage panel.
const accountName = (dir) => dir?.match(/\/\.claude-([^/]+)\/?$/)?.[1] ?? "main";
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
const GREEN = "#4ec27a", YELLOW = "#e8c547", ORANGE = "#f2903d", RED = "#f05252";
// More effort, redder.
const EFFORT = { low: GREEN, medium: YELLOW, high: ORANGE, xhigh: "#f26a45", max: RED };

// The minutes after an answer that an agent past its model's sweet spot gets
// /compact, 0 for never. The shepherdr-limits bar has the switch.
const compactMinutes = () => shared("compact.minutes") ?? 5;

// The % is the window left, and the line on the bar is where the conversation gets
// compacted: past the sweet spot, or by the agent itself when that's off. The color is how urgent it is to compact, by how far past
// the model's sweet spot it is.
const CONTEXT_TONES = [GREEN, YELLOW, ORANGE, RED];
const TRACK = 44;

const AGENTS = ["claude-code", "antigravity", "pi", "codex"];
const fmt = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    this.agentInfo = null;
    if (checking()) return;
    this.read(cx);
    cx.timer.every(2000, (cx) => { this.read(cx); this.compact(cx); });
  }

  // Compacts the agent's conversation a while after it finishes an answer.
  compact(cx) {
    const p = this.owner, info = this.agentInfo;
    if (!p?.terminal || !compacts(p.app)) return;
    p.compact ??= new AutoCompact(p.app, p.terminal, { hc, sleep: (ms) => cx.sleep(ms) });
    const a = agents().find((x) => x.pane === props()?.pane);
    if (!a) return;
    const since = a.status === "done" || a.status === "idle" ? a.since : null;
    const due = info?.tokens >= sweetSpot(info?.model);
    cx.spawn(() => p.compact.tick({ since, minutes: compactMinutes(), due })
      .catch((e) => console.log(`compact: ${p.terminal}: ${e}`)));
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  // A switch away and back starts a new read even for the same terminal.
  currentOwner(cx) {
    const { app, terminal } = this.me() ?? {};
    if (app !== this.owner?.app || terminal !== this.owner?.terminal) {
      this.owner?.codex?.stop();
      this.owner = { app, terminal };
      if (this.agentInfo) { this.agentInfo = null; cx.notify(); }
    }
    return this.owner;
  }

  // The agent's latest model, effort and context, for agent panes.
  read(cx) {
    const p = this.currentOwner(cx);
    if (!AGENTS.includes(p?.app) || !p.terminal || p.busy) return;
    p.busy = true;
    cx.spawn(async (cx) => {
      try {
        if (p !== this.owner) return;
        if (p.app === "codex") {
          p.codex ??= new CodexSession(p.terminal, { hc, exec, readTextFile, watchFolder });
          const info = await p.codex.read(cx).catch(() => { p.codex.stop(); return null; });
          // A delayed lookup may have started a watch after the switch.
          if (p !== this.currentOwner(cx)) { p.codex.stop(); return; }
          if (this.agentInfo !== info) {
            this.agentInfo = info;
            cx.notify();
          }
          return;
        }
        const [text, accounts] = await Promise.all([this.fetch(p).catch(() => null), readAccounts()]);
        if (p !== this.currentOwner(cx)) return;
        const seen = text + JSON.stringify(accounts);
        if (seen === p.seen) return;
        p.seen = seen;
        this.accounts = accounts;
        try { this.agentInfo = text ? JSON.parse(text) : null; } catch { this.agentInfo = null; }
        cx.notify();
      } finally { p.busy = false; }
    });
  }

  // Claude Code, Antigravity and pi save one JSON file per terminal.
  async fetch(p) {
    const slash = p.terminal.indexOf("/");
    const on = slash < 0 ? null : p.terminal.slice(0, slash);
    const id = p.terminal.slice(slash + 1);
    if (!on) return readTextFile(`${home()}/.cache/herdr-agents/${id}.json`);
    return (await exec("/bin/sh", ["-c", 'cat "$HOME/.cache/herdr-agents/$1.json" 2>/dev/null', "sh", id], { on, timeout: 5000 })).stdout || null;
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/shepherdr-pane/${icon}.svg`).size(14));
  }

  // Model, effort, the context left (a bar that empties, with a line where it
  // gets compacted, the % and the tokens used), then the account.
  info(t, p) {
    const c = this.agentInfo;
    if (!c || p.app !== this.owner.app || p.terminal !== this.owner.terminal) return null;
    const tokens = typeof c.tokens === "number" ? c.tokens : null;
    const limit = c.window ? contextLimit(p.app, c) : null;
    const line = compactMinutes() && compacts(p.app) ? Math.min(sweetSpot(c.model), limit) : limit;
    const leftAt = (n) => this.owner.codex ? codexLeft(n, c.window) : Math.max(0, Math.round(100 * (1 - n / c.window)));
    const left = tokens == null || !limit ? null : leftAt(tokens);
    const color = left == null ? null : CONTEXT_TONES[contextLevel(c.model, tokens, limit)];
    const account = c.account == null ? null : look(t, this.accounts, "claude", accountName(c.account));
    const tint = account?.color ?? t.ansi3 ?? t.accent;
    return h_flex().flex_none().gap(10).items_center()
      .when(Boolean(c.model), (el) => el.child(div().text_color(t.foreground).child(c.model)))
      .when(Boolean(c.effort), (el) => el.child(div().px(6).h(18).flex().items_center().rounded(5)
        .bg(`${EFFORT[c.effort] ?? t.dim}26`).text_size(11).text_color(EFFORT[c.effort] ?? t.dim).child(c.effort)))
      .when(left != null, (el) => el.child(h_flex().gap(6).items_center()
        .child(div().w(TRACK).h(5).relative().rounded(3).bg(t.border)
          .child(div().h_full().rounded(3).bg(color).w(`${Math.max(4, left)}%`))
          .when(line < c.window, (bar) => bar.child(div().absolute().top(-3).h(11).w(2).rounded(1).bg(t.foreground)
            .left(TRACK * leftAt(line) / 100))))
        .child(div().text_color(color).child(`${left}%`))
        .child(div().text_color(t.dim).child(`context · ${fmt(tokens)}`))))
      .when(Boolean(account), (el) => el.child(div().px(7).h(18).flex().items_center().rounded(9).bg(`${tint}26`)
        .text_size(11).text_color(tint).child(account.name)));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    const info = this.info(t, p);
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(Boolean(info), (el) => el.child(info))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
