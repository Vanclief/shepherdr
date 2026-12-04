// The browser-harness daemons on this computer, from daemons.sh: one row per
// daemon with its state, how long it has been up and the page it is on, and a
// button that stops it (`daemons.sh stop`, which first checks it is still the
// daemon the row shows). A daemon that answers but has lost its browser (often
// left over for days) is tinted orange so it stands out. Pulls every 20 seconds
// while the side panel shows it, and on ↻.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { appHome, exec, theme, checking, layout } from "herdr";

const EVERY = 20000, ORANGE = "#f2903d";
const HELPER = () => `${appHome()}/mods/shepherdr-browsers/daemons.sh`;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Polls only while the side panel shows this mod.
function shown() {
  const root = layout(), panel = find(root, "panel");
  return Boolean(panel && !panel.hidden && find(root, "panel-body")?.active === "browsers");
}

// A row's id: a daemon's name, or the pid of a process with none (never the same).
const keyOf = (d) => (d.name != null ? `name-${d.name}` : `pid-${d.pid}`);

const ago = (seconds) => {
  const d = Date.now() / 1000 - seconds;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : `${Math.round(d / 86400)}d`;
};

// The harness marks the tabs it drives with a horse in front of the title.
const title = (s) => (s ?? "").replace(/^\u{1F434}\s*/u, "");

export default class Browsers extends View {
  init(_props, cx) {
    this.daemons = [];
    this.note = null;
    this.loading = false;
    this.again = false; // a pull was asked for while one was running
    this.at = 0; // when the last pull started
    this.stopping = new Set(); // row keys being stopped
    this.failed = new Map(); // row key -> { why, at }: a stop that failed
    if (checking()) return;
    this.load(cx);
    cx.timer.every(EVERY, (cx) => { if (shown()) this.load(cx); });
  }

  load(cx) {
    if (this.loading) { this.again = true; return; }
    this.loading = true;
    const began = this.at = Date.now();
    cx.spawn(async (cx) => {
      try {
        const r = await exec(HELPER(), [], { timeout: 20000 });
        if (r.code !== 0) {
          this.daemons = [];
          this.note = r.code === 3 ? "browser-harness is not installed" : r.stderr.trim().split("\n").pop() || "daemons.sh failed";
        } else {
          this.daemons = JSON.parse(r.stdout);
          this.note = this.daemons.length ? null : "No browser daemons";
          for (const [k, f] of this.failed) if (f.at < began) this.failed.delete(k);
        }
      } catch (e) {
        this.daemons = [];
        this.note = String(e.message ?? e);
      } finally {
        this.loading = false;
        if (this.again) { this.again = false; this.load(cx); }
        cx.notify();
      }
    });
  }

  // Stops the daemon a row shows, then pulls the list again. When daemons.sh
  // refuses or the stop fails, its last line stays on the row until a later pull.
  stop(d, cx) {
    const key = keyOf(d);
    if (this.stopping.has(key)) return;
    this.stopping.add(key);
    this.failed.delete(key);
    cx.spawn(async (cx) => {
      let why = null;
      try {
        const args = d.name != null
          ? ["stop", d.name, String(d.pid ?? ""), String(d.started ?? ""), d.alive ? "alive" : "dead"]
          : ["kill", String(d.pid), String(d.started ?? "")];
        const r = await exec(HELPER(), args, { timeout: 70000 });
        if (r.code !== 0) why = r.stderr.trim().split("\n").pop() || "Stop failed";
      } catch (e) {
        why = String(e.message ?? e);
      }
      this.stopping.delete(key);
      if (why) this.failed.set(key, { why, at: Date.now() });
      else this.load(cx);
      cx.notify();
    });
  }

  render(cx) {
    // Back on screen after a while hidden: pull now rather than at the next tick.
    if (!checking() && !this.loading && shown() && Date.now() - this.at > EVERY) this.load(cx);
    const t = theme();
    // Connected to a browser; waiting for Chrome's Allow; up but not answering
    // yet; answering without a browser (stale); or only files left behind.
    const STATE = {
      connected: [t.done, "Browser connected", null],
      waiting: [t.working, "Waiting for Chrome's Allow remote debugging popup", "Waiting for Chrome's Allow"],
      starting: [t.muted, "Running, not answering yet", "Starting, or not answering"],
      stale: [ORANGE, "Running, no browser", "Up, no browser"],
      dead: [t.border, "Not running: files left behind", "Not running"],
    };

    const stopButton = (d) => {
      const key = keyOf(d), busy = this.stopping.has(key);
      return div().id(`browser-stop-${key}`).size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
        .text_color(busy ? t.working : t.dim).hover((s) => s.bg(t.hover).text_color(t.blocked))
        .tooltip(d.name == null ? "Kill process" : d.alive ? "Stop daemon" : "Clean up")
        .on_click((_e, cx) => { this.stop(d, cx); cx.notify(); })
        .child(busy
          ? svg("mods/workspace-chrome/spinner.svg").size(12).spin(900)
          : svg(d.alive ? "mods/workspace-chrome/square.svg" : "mods/workspace-chrome/x.svg").size(11));
    };

    const row = (d) => {
      const key = keyOf(d), state = STATE[d.state] ? d.state : "dead", failed = this.failed.get(key);
      const [dot, dotText] = STATE[state];
      // A process with no files here: from another BH_HOME, or its files were deleted.
      const line = d.name == null ? "No runtime files here" : STATE[state][2];
      const page = d.connected && (d.title || d.url);
      return v_flex().id(`browser-${key}`).flex_none().px(10).py(8).gap(4).rounded(8)
        .border_1().border_color(state === "stale" ? `${ORANGE}66` : "#00000000")
        .when(state === "stale", (el) => el.bg(`${ORANGE}14`))
        // Name line: state dot, name, kind, how long it has been up, stop.
        .child(h_flex().gap(8).items_center()
          .child(div().id(`browser-dot-${key}`).size(8).flex_none().rounded(4).bg(dot).tooltip(dotText))
          .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(state === "dead" ? t.muted : t.foreground)
            .child(d.name ?? `pid ${d.pid}`))
          .when(Boolean(d.kind), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(d.kind)))
          .child(div().flex_1())
          .when(d.started != null, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(d.started))))
          .child(stopButton(d)))
        // The page it is on, or why it has none.
        .when(Boolean(page), (el) => el
          .child(div().id(`browser-title-${key}`).pl(16).min_w(0).truncate().text_size(12).text_color(t.foreground)
            .tooltip(title(d.title)).child(title(d.title) || "(untitled)"))
          .when(Boolean(d.url), (el) => el.child(div().id(`browser-url-${key}`).pl(16).min_w(0).truncate().text_size(11)
            .text_color(t.dim).tooltip(d.url).child(d.url))))
        .when(Boolean(line), (el) => el.child(div().pl(16).text_size(11.5).text_color(state === "stale" ? ORANGE : t.dim).child(line)))
        .when(Boolean(failed), (el) => el.child(div().pl(16).text_size(11.5).text_color(t.blocked).child(failed.why)));
    };

    return v_flex().id("browsers").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("Browsers"))
        .when(this.daemons.length > 0, (el) => el.child(div().h(18).px(6).flex().items_center().rounded(9).bg(t.raised)
          .text_size(10.5).font_medium().text_color(t.muted).child(String(this.daemons.length))))
        .child(div().flex_1())
        .child(div().id("browsers-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(this.loading ? t.working : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh")
          .on_click((_e, cx) => { this.load(cx); cx.notify(); })
          .child(this.loading
            ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900)
            : svg("mods/shepherdr-browsers/refresh.svg").size(13))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("browsers-list").absolute().inset_0().overflow_y_scroll().p(6).gap(4).children(this.daemons.map(row))
          .when(this.daemons.length === 0, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.note ?? (this.loading ? "Loading browsers…" : "")))))
        .child(Scrollbar.vertical("browsers-list").absolute().inset_0()));
  }
}
