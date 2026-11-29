// Herdr's pane bar (`pane`) with Claude Code's model, effort, context left and
// account on the right, for panes running Claude Code. Those come from
// claude-statusline.sh, which Claude Code's status line command calls; it keeps
// them in ~/.cache/herdr-claude/<terminal>.json. Put the bar at the bottom with
// "position": "bottom" in the layout's pane header.
// Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, appHome, layout, readTextFile, exec, checking } from "herdr";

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

// The repo a git folder (git's common dir) belongs to: ~/x/.git and ~/x.git are "x".
const base = (path) => path.slice(path.lastIndexOf("/") + 1);
const repoName = (common) => (common.endsWith("/.git") ? base(common.slice(0, -5)) : base(common).replace(/\.git$/, ""));

// ~/.claude-emma is "emma"; ~/.claude (or no CLAUDE_CONFIG_DIR) is "main", as in the usage panel.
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

// The % is the window left, as Claude Code shows it. The color is how well the
// model still reads that much: models read long contexts worse well before the
// window is full (RULER, NoLiMa, Chroma's "Context Rot"). Most hold up to about
// 100k tokens and are clearly worse past 200k, so it turns yellow at 100k,
// orange at 150k and red at 200k tokens, whatever the window. A small window
// also turns at half, three quarters and 90% used.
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
    this.trees = {}; // folder -> the repo it's a worktree of, or null when it isn't one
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
    if (p?.branch && p.cwd) this.findTree(p, cx);
    if (p?.app !== "claude-code" || !p.terminal || p.terminal.includes("/")) {
      if (this.claude) { this.claude = null; cx.notify(); }
      return;
    }
    cx.spawn(async (cx) => {
      const [text, accounts] = await Promise.all([
        readTextFile(`${home()}/.cache/herdr-claude/${p.terminal}.json`).catch(() => null), readAccounts()]);
      const seen = text + JSON.stringify(accounts);
      if (seen === this.seen) return;
      this.seen = seen;
      this.accounts = accounts;
      try { this.claude = text ? JSON.parse(text) : null; } catch { this.claude = null; }
      cx.notify();
    });
  }

  // Whether the pane's folder is a git worktree, and of which repo: asked once
  // per folder (on the pane's machine), since that doesn't change.
  findTree(p, cx) {
    const on = p.pane.includes("/") ? p.pane.split("/")[0] : null;
    const key = JSON.stringify([on, p.cwd]);
    if (key in this.trees) return;
    this.trees[key] = null;
    cx.spawn(async (cx) => {
      const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"], { cwd: p.cwd, on }).catch(() => null);
      if (r?.code !== 0) return;
      const [top, common] = r.stdout.trim().split("\n");
      if (!top || !common || common === `${top}/.git`) return;
      this.trees[key] = repoName(common);
      cx.notify();
    });
  }

  // The branch, and for a worktree the repo instead of its long folder.
  place(t, p) {
    const on = p.pane.includes("/") ? p.pane.split("/")[0] : null;
    const repo = this.trees[JSON.stringify([on, p.cwd])];
    const where = div().flex_1().min_w(0).truncate().text_color(t.dim).child(repo ? `worktree of ${repo}` : folder(p.cwd));
    if (!p.branch) return [where];
    const branch = h_flex().flex_none().max_w(320).gap(4).items_center().text_color(repo ? t.ansi5 ?? t.accent : t.ansi4 ?? t.accent)
      .child(svg("mods/workspace-chrome/git-branch.svg").size(12).flex_none())
      .child(div().min_w(0).truncate().child(p.branch));
    return [branch, where];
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

  // Model, effort, the context left (a bar that empties, the % and the tokens
  // used), then the account.
  info(t) {
    const c = this.claude;
    if (!c) return null;
    const tokens = typeof c.tokens === "number" ? c.tokens : null;
    const left = tokens == null || !c.window ? null : Math.max(0, Math.round(100 * (1 - tokens / c.window)));
    const color = left == null ? null : contextTone(tokens, c.window);
    const account = look(t, this.accounts, "claude", accountName(c.account));
    const tint = account.color ?? t.ansi3 ?? t.accent;
    return h_flex().flex_none().gap(10).items_center()
      .when(Boolean(c.model), (el) => el.child(div().text_color(t.foreground).child(c.model)))
      .when(Boolean(c.effort), (el) => el.child(div().px(6).h(18).flex().items_center().rounded(5)
        .bg(`${EFFORT[c.effort] ?? t.dim}26`).text_size(11).text_color(EFFORT[c.effort] ?? t.dim).child(c.effort)))
      .when(left != null, (el) => el.child(h_flex().gap(6).items_center()
        .child(div().w(44).h(5).rounded(3).bg(t.border)
          .child(div().h_full().rounded(3).bg(color).w(`${Math.max(4, left)}%`)))
        .child(div().text_color(color).child(`${left}%`))
        .child(div().text_color(t.dim).child(`context · ${fmt(tokens)}`))))
      .child(div().px(7).h(18).flex().items_center().rounded(9).bg(`${tint}26`).text_size(11).text_color(tint)
        .child(account.name));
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
      .children(this.place(t, p))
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
