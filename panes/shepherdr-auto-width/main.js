// Gives each pane of the shown tab CAP px: the main block's max is
// panes * CAP + gaps (a zoomed tab counts as one pane). Its "split-right"
// command widens the block before splitting, so the first pane never
// squeezes and springs back.
import { View, div } from "gpui-kit";
import { layout, spaces, focused, run, checking, nextCommand } from "herdr";

const CAP = 1000;
const GAP = 8; // the pane gap in shepherdr.json
const BLOCK = "main";

const find = (node, id) => {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const hit = find(c, id);
    if (hit) return hit;
  }
  return null;
};

const shownTab = () => {
  const id = focused()?.tab;
  for (const s of spaces()) {
    const t = s.tabs.find((t) => t.id === id);
    if (t) return t;
  }
  return null;
};

const shownPanes = () => {
  const tab = shownTab();
  if (!tab || tab.zoomed) return 1;
  return Math.max(1, tab.panes);
};

const widthFor = (panes) => panes * CAP + (panes - 1) * GAP;

export default class AutoWidth extends View {
  init(_props, cx) {
    this.pending = undefined;
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c === "split-right") {
          this.apply(widthFor(shownPanes() + 1));
          run("pane.split", { direction: "right" });
        }
      }
    });
  }

  render() {
    if (!checking()) this.apply(widthFor(shownPanes()));
    return div();
  }

  apply(want) {
    const tree = layout();
    if (!find(tree, BLOCK)) return;

    if (find(tree, BLOCK).max === want) {
      this.pending = undefined;
      return;
    }
    if (this.pending === want) return;
    this.pending = want;

    const next = JSON.parse(JSON.stringify(tree));
    find(next, BLOCK).max = want;
    run("layout.set", { layout: next });
  }
}
