// The browser-harness daemons on this computer, from daemons.sh: one row per
// daemon with its state, how long it has been up and the page it is on, and a
// button that stops it (`browser-harness --reload` for its name). A daemon that
// is up but has lost its browser (often left over for days) is tinted orange so
// it stands out; one waiting for Chrome's "Allow remote debugging?" is not.
// Pulls every 20 seconds and on ↻.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { appHome, exec, theme, checking } from "herdr";

const EVERY = 20000, ORANGE = "#f2903d";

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
    this.stopping = new Set(); // names (or pids) being stopped
    if (checking()) return;
    this.load(cx);
    cx.timer.every(EVERY, (cx) => this.load(cx));
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(`${appHome()}/mods/shepherdr-browsers/daemons.sh`, [], { timeout: 20000 });
        if (r.code === 3) { this.daemons = []; this.note = "browser-harness is not installed"; }
        else if (r.code !== 0) this.note = r.stderr.trim().split("\n").pop() || "daemons.sh failed";
        else {
          this.daemons = JSON.parse(r.stdout);
          this.note = this.daemons.length ? null : "No browser daemons";
        }
      } catch (e) {
        this.note = String(e.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  // Stops one daemon, then pulls the list again. One without a name (no files
  // left) can only be signalled by its pid.
  stop(d, cx) {
    const key = d.name ?? String(d.pid);
    if (this.stopping.has(key)) return;
    this.stopping.add(key);
    cx.spawn(async (cx) => {
      try {
        await (d.name ? exec("env", [`BU_NAME=${d.name}`, "browser-harness", "--reload"], { timeout: 60000 }) : exec("kill", [String(d.pid)]));
      } catch {}
      this.stopping.delete(key);
      this.load(cx);
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    // Connected to a browser; waiting for Chrome's Allow; up without one (stale); or only files left behind.
    const STATE = {
      connected: [t.done, "Browser connected", null],
      waiting: [t.working, "Waiting for Chrome's Allow remote debugging popup", "Waiting for Chrome's Allow"],
      stale: [ORANGE, "Running, no browser", "Up, no browser"],
      dead: [t.border, "Not running: files left behind", "Not running"],
    };

    const stopButton = (d) => {
      const key = d.name ?? String(d.pid), busy = this.stopping.has(key);
      return div().id(`browser-stop-${key}`).size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
        .text_color(busy ? t.working : t.dim).hover((s) => s.bg(t.hover).text_color(t.blocked))
        .tooltip(d.alive ? "Stop daemon" : "Clean up")
        .on_click((_e, cx) => { this.stop(d, cx); cx.notify(); })
        .child(busy
          ? svg("mods/workspace-chrome/spinner.svg").size(12).spin(900)
          : svg(d.alive ? "mods/workspace-chrome/square.svg" : "mods/workspace-chrome/x.svg").size(11));
    };

    const row = (d) => {
      const key = d.name ?? String(d.pid);
      const state = d.connected ? "connected" : d.waiting ? "waiting" : d.alive ? "stale" : "dead";
      const [dot, dotText, line] = STATE[state];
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
        .when(Boolean(line), (el) => el.child(div().pl(16).text_size(11.5).text_color(state === "stale" ? ORANGE : t.dim).child(line)));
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
