// Herdr's pane bar (`pane`) with Claude Code's model, effort, context left and
// account on the right, for panes running Claude Code. Those come from
// claude-statusline.sh, which Claude Code's status line command calls; it keeps
// them in ~/.cache/herdr-claude/<terminal>.json. Put the bar at the bottom with
// "position": "bottom" in the layout's pane header.
// Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, readTextFile, checking } from "herdr";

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

// ~/.claude-emma is "emma"; ~/.claude (or no CLAUDE_CONFIG_DIR) is "main", as in the usage panel.
const accountName = (dir) => dir?.match(/\/\.claude-([^/]+)\/?$/)?.[1] ?? "main";
const GREEN = "#4ec27a", YELLOW = "#e8c547", ORANGE = "#f2903d", RED = "#f05252";
// More effort, redder.
const EFFORT = { low: GREEN, medium: YELLOW, high: ORANGE, xhigh: "#f26a45", max: RED };

// How used the context is, by tokens rather than by share of the window: models
// read long contexts worse well before their window is full (RULER, NoLiMa,
// Chroma's "Context Rot"). Most hold up to about 100k tokens, slip after it and
// are clearly worse past 200k, so the steps are 100k, 150k and 200k, wherever
// the window ends. A small window also steps at half, three quarters and 90%.
const STEPS = [100_000, 150_000, 200_000];
function contextTone(tokens, window) {
  const share = window ? tokens / window : 0;
  const level = Math.max(STEPS.filter((n) => tokens >= n).length, [0.5, 0.75, 0.9].filter((n) => share >= n).length);
  return [GREEN, YELLOW, ORANGE, RED][level];
}
const fmt = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

export default class Pane extends View {
  init(_props, cx) {
    this.hovered = false;
    this.claude = null;
    if (checking()) return;
    this.read(cx);
    cx.timer.every(2000, (cx) => this.read(cx));
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  // Claude's latest status line, for Claude Code panes on this computer.
  read(cx) {
    const p = this.me();
    if (p?.app !== "claude-code" || !p.terminal || p.terminal.includes("/")) {
      if (this.claude) { this.claude = null; cx.notify(); }
      return;
    }
    cx.spawn(async (cx) => {
      const text = await readTextFile(`${home()}/.cache/herdr-claude/${p.terminal}.json`).catch(() => null);
      if (text === this.text) return;
      this.text = text;
      try { this.claude = text ? JSON.parse(text) : null; } catch { this.claude = null; }
      cx.notify();
    });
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
      .child(svg(`mods/my-pane/${icon}.svg`).size(14));
  }

  // Model, effort, the context used (a bar that fills up to 200k tokens, where it
  // turns red, and the tokens and share of the window), then the account.
  info(t) {
    const c = this.claude;
    if (!c) return null;
    const tokens = typeof c.tokens === "number" ? c.tokens : null;
    const color = tokens == null ? null : contextTone(tokens, c.window);
    const tint = t.ansi3 ?? t.accent;
    return h_flex().flex_none().gap(10).items_center()
      .when(Boolean(c.model), (el) => el.child(div().text_color(t.foreground).child(c.model)))
      .when(Boolean(c.effort), (el) => el.child(div().px(6).h(18).flex().items_center().rounded(5)
        .bg(`${EFFORT[c.effort] ?? t.dim}26`).text_size(11).text_color(EFFORT[c.effort] ?? t.dim).child(c.effort)))
      .when(tokens != null, (el) => el.child(h_flex().gap(6).items_center()
        .child(div().w(44).h(5).rounded(3).bg(t.border)
          .child(div().h_full().rounded(3).bg(color).w(`${Math.max(4, Math.min(100, (tokens / STEPS[2]) * 100))}%`)))
        .child(div().text_color(color).child(fmt(tokens)))
        .when(Boolean(c.window), (el) => el.child(div().text_color(t.dim).child(`${Math.round((tokens / c.window) * 100)}% of ${fmt(c.window)}`)))))
      .child(div().px(7).h(18).flex().items_center().rounded(9).bg(`${tint}26`).text_size(11).text_color(tint)
        .child(accountName(c.account)));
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
    const info = this.info(t);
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
