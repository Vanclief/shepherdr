// tmux-style prefix: ctrl-s (keys.json: "mod.open:shepherdr-prefix") opens this popup,
// and the next key picks the action. Any other key just closes it.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, theme, props, closeOverlay, layout } from "herdr";

const go = (direction) => ["pane.go", { direction }];
const split = (direction) => ["pane.split", { direction }];
const find = (node, id) => node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean);
// Shows the side panel with the PRs mod, or hides it if that's what it shows.
const togglePrs = () => {
  const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
  if (panel && !panel.hidden && body?.active === "prs") return run("layout.hide", { id: "panel" });
  run("layout.select", { stack: "panel-body", child: "prs" });
  run("layout.show", { id: "panel" });
};
const ACTIONS = {
  n: ["tab.next"],
  p: ["tab.prev"],
  t: ["tab.new"],
  x: ["tab.close"],
  h: go("left"), left: go("left"),
  down: go("down"),
  up: go("up"),
  j: ["space.next"],
  k: ["space.prev"],
  l: go("right"), right: go("right"),
  z: ["pane.zoom"],
  a: ["mod.open", { name: "shepherdr-claude-account" }],
  g: togglePrs,
  "%": split("right"), "\\": split("right"),
  '"': split("down"), "-": split("down"),
};

export default class Prefix extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(50, () => this.handle.focus());
  }

  render() {
    const t = theme();
    return h_flex()
      .id("prefix")
      .track_focus(this.handle)
      .size_full()
      .px(14)
      .gap(14)
      .items_center()
      .bg(t.popover)
      .text_size(13)
      .text_color(t.muted)
      .on_key_down((e, cx) => {
        cx.stop_propagation();
        closeOverlay(props().overlay);
        // key_char catches shifted keys (% and "); key covers arrows and ctrl held down.
        const action = ACTIONS[e.key_char] ?? ACTIONS[e.key];
        if (typeof action === "function") action();
        else if (action) run(...action);
      })
      .child(div().text_color(t.accent).font_semibold().child("ctrl-s"))
      .child(div().child("n  next tab"))
      .child(div().child("p  prev tab"))
      .child(div().child("t  new tab"))
      .child(div().child("x  close tab"))
      .child(div().child("j/k  space"))
      .child(div().child("h/l/arrows  pane"))
      .child(div().child("z  zoom"))
      .child(div().child("a  account"))
      .child(div().child("g  PRs"))
      .child(div().child("% \\  split right"))
      .child(div().child("\" -  split down"));
  }
}
