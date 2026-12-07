// The browser-harness daemons on this computer, from daemons.sh: one row per
// daemon with its state, how long it has been up, the page it is on and the
// Herdr session that started it (click it to go there), and a Stop that asks
// once more before it stops it (`daemons.sh stop`, which first checks it is
// still the daemon the row shows). The state is a word: filled while the daemon
// is up, red with an x for one that answers but has lost its browser (often
// left over for days). Pulls every 20 seconds while the side panel shows it,
// and on ↻.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { appHome, exec, run, agents, panes, theme, checking, layout } from "herdr";

const EVERY = 20000;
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

// A URL as people read it: host and path, without the scheme, "www.", query or fragment.
const shortUrl = (u) => (u ?? "").replace(/^[a-z][\w+.-]*:\/\//i, "").replace(/^www\./, "").replace(/[?#].*$/, "").replace(/(.)\/$/, "$1");

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// The session in a Herdr terminal: its name, where it is and its program, or
// null once the terminal is gone.
function session(terminal) {
  const a = agents().find((x) => x.address === terminal);
  if (a) return { name: a.pane_name ?? (clean(a.title) || a.program.name), where: `${a.space_name} / ${a.tab_name}`, program: a.program, agent: true };
  const p = panes().find((x) => x.terminal === terminal);
  return p ? { name: p.name ?? (clean(p.title) || p.program.name), where: null, program: p.program, agent: false } : null;
}

export default class Browsers extends View {
  init(_props, cx) {
    this.daemons = [];
    this.note = null;
    this.loading = false;
    this.again = false; // a pull was asked for while one was running
    this.at = 0; // when the last pull started
    this.stopping = new Set(); // row keys being stopped
    this.armed = null; // the row key whose Stop was clicked once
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
    // The state as the helper names it: its color, whether it is up now, and what it means.
    // Green has a browser, yellow waits on you, blue is on its way, red has lost its browser.
    const STATE = {
      connected: [t.ansi2, true, "Has a browser"],
      waiting: [t.ansi3, true, "Waiting for you to click Allow in Chrome's remote debugging popup"],
      starting: [t.ansi4, true, "Up, not answering yet"],
      stale: [t.ansi1, true, "Up, but it has lost its browser"],
      dead: [t.dim, false, "Not running: only its files are left"],
    };

    // The state word is the light, drawn like the other status words in Herdr: a tint of its
    // color while the daemon is up, an outline when it is not, and an x where it is broken.
    const stateWord = (key, state) => {
      const [color, up, means] = STATE[state];
      return h_flex().id(`browser-state-${key}`).h(18).px(6).gap(3).flex_none().items_center().rounded(5)
        .text_size(10.5).font_semibold().text_color(color).tooltip(means)
        .when(up, (el) => el.bg(`${color}26`))
        .when(!up, (el) => el.border_1().border_color(color))
        .when(state === "stale", (el) => el.child(svg("mods/workspace-chrome/x.svg").size(10)))
        .child(state);
    };

    // How long it has been up, with the moment it started in the tooltip.
    const uptime = (d, key) => d.started == null ? null : h_flex().id(`browser-up-${key}`).flex_none().gap(4).items_center()
      .text_size(11).text_color(t.dim).tooltip(`Up since ${new Date(d.started * 1000).toLocaleString()}`)
      .child(svg("mods/workspace-chrome/clock.svg").size(11)).child(ago(d.started));

    // Stop (or Kill, for a process with no files) asks once more in place; Clean only deletes leftover files.
    // `quiet`: only its word until the row is pointed at. Red once it asks.
    const stopButton = (d, quiet = false) => {
      const key = keyOf(d), busy = this.stopping.has(key), armed = this.armed === key;
      const label = d.name == null ? "Kill" : d.alive ? "Stop" : "Clean";
      return h_flex().id(`browser-stop-${key}`).h(20).min_w(36).px(6).flex_none().items_center().justify_center().rounded(5)
        .cursor_pointer().text_size(11).font_medium()
        .when(armed, (el) => el.bg(t.ansi1).text_color(t.background))
        .when(!armed, (el) => el.when(!quiet, (el) => el.bg(t.raised)).text_color(quiet ? t.dim : t.muted)
          .hover((s) => (d.alive ? s.bg(`${t.ansi1}26`).text_color(t.ansi1) : s.bg(t.hover).text_color(t.foreground))))
        .tooltip(d.name == null ? "Kill this process" : d.alive ? "Stop this daemon" : "Delete its leftover files")
        .on_click((_e, cx) => {
          if (busy) return;
          if (d.alive && !armed) {
            this.armed = key;
            cx.timer.after(3000, (cx) => { if (this.armed === key) { this.armed = null; cx.notify(); } });
          } else {
            this.armed = null;
            this.stop(d, cx);
          }
          cx.notify();
        })
        .child(busy ? svg("mods/workspace-chrome/spinner.svg").size(11).spin(900) : armed ? `${label}?` : label);
    };

    // The session that started the daemon: its program's icon and its name. Click to go there.
    // Closed: the terminal's id, dim.
    const startedBy = (key, terminal, size = 11) => {
      const s = session(terminal);
      if (!s) return h_flex().id(`browser-session-${key}`).min_w(0).gap(6).items_center().text_size(size).text_color(t.dim)
        .tooltip("The terminal that started it is closed")
        .child(svg("mods/workspace-chrome/terminal.svg").size(12).flex_none()).child(`${terminal} closed`);
      const icon = s.program?.icon;
      return h_flex().id(`browser-session-${key}`).min_w(0).gap(6).items_center().text_size(size).cursor_pointer()
        .text_color(t.muted).hover((el) => el.text_color(t.foreground))
        .tooltip("Started by this session: click to go to it")
        .on_click(() => run(s.agent ? "agent.focus" : "pane.focus", { terminal }))
        .child(!icon ? svg("mods/workspace-chrome/terminal.svg").size(12).flex_none()
          : s.program.tint ? svg(icon).size(12).flex_none() : image(icon).size(12).flex_none())
        .child(div().min_w(0).truncate().child(s.name))
        .when(Boolean(s.where), (el) => el.child(div().flex_none().text_color(t.dim).child(s.where)));
    };

    // What the row still needs words for: what to do about a waiting one, and a process with no files here
    // (from another BH_HOME, or its files were deleted).
    const noteOf = (d, state) => (d.name == null ? "No runtime files here" : state === "waiting" ? "Click Allow in Chrome" : null);

    // An inset strip, like a small address bar: an icon, then the text. `tint` colors a strip that asks or failed.
    const strip = (id, icon, body, tint = null) => h_flex().id(id).min_w(0).px(8).py(6).gap(8).items_start().rounded(6)
      .when(!tint, (el) => el.bg(t.raised))
      .when(Boolean(tint), (el) => el.bg(`${tint}1a`).text_color(tint))
      .child(div().flex_none().h(17).flex().items_center().child(icon))
      .child(v_flex().flex_1().min_w(0).gap(1).children([].concat(body)));

    // A row: the state, name, kind, how long it has been up and Stop; under it the page in an inset strip
    // (or what to do, or what failed, in a strip of its color); then, quietly, the session that started it.
    const row = (d, i) => {
      const key = keyOf(d), state = STATE[d.state] ? d.state : "dead", failed = this.failed.get(key);
      const page = d.connected && (d.title || d.url);
      const head = title(d.title) || shortUrl(d.url) || "(untitled)";
      const note = noteOf(d, state);
      return v_flex().id(`browser-${key}`).flex_none().px(14).pt(10).pb(11).gap(7)
        .when(i < this.daemons.length - 1, (el) => el.border_b(1).border_color(t.border))
        .child(h_flex().h(20).gap(8).items_center()
          .child(stateWord(key, state))
          .child(div().min_w(0).truncate().text_size(13).font_medium().text_color(state === "dead" ? t.muted : t.foreground)
            .child(d.name ?? `pid ${d.pid}`))
          .when(Boolean(d.kind), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(d.kind)))
          .child(div().flex_1())
          .when(d.started != null, (el) => el.child(uptime(d, key)))
          .child(stopButton(d)))
        // The page it is on: its title, and where it is in short; the full URL in the tooltip.
        .when(Boolean(page), (el) => el.child(strip(`browser-page-${key}`,
          svg("mods/shepherdr-browsers/browser.svg").size(13).text_color(t.muted),
          [div().id(`browser-title-${key}`).min_w(0).truncate().text_size(12).text_color(t.foreground)
            .tooltip(d.title ? title(d.title) : d.url).child(head),
           ...(d.url && title(d.title) ? [div().id(`browser-url-${key}`).min_w(0).truncate().text_size(11).text_color(t.dim)
             .tooltip(d.url).child(shortUrl(d.url))] : [])])))
        .when(state === "waiting", (el) => el.child(strip(`browser-note-${key}`,
          svg("mods/shepherdr-browsers/browser.svg").size(13), div().text_size(11.5).child(note), t.ansi3)))
        .when(Boolean(note) && state !== "waiting", (el) => el.child(div().text_size(11.5).text_color(t.dim).child(note)))
        .when(Boolean(failed), (el) => el.child(strip(`browser-failed-${key}`,
          svg("mods/workspace-chrome/x.svg").size(12), div().min_w(0).text_size(11.5).child(failed.why), t.ansi1)))
        .when(Boolean(d.terminal), (el) => el.child(div().pl(2).child(startedBy(key, d.terminal))));
    };

    const stale = this.daemons.filter((d) => d.state === "stale").length;
    return v_flex().id("browsers").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("Browsers"))
        .when(this.daemons.length > 0, (el) => el.child(div().h(18).px(6).flex().items_center().rounded(9).bg(t.raised)
          .text_size(10.5).font_medium().text_color(t.muted).child(String(this.daemons.length))))
        .when(stale > 0, (el) => el.child(h_flex().id("browsers-stale").h(18).px(6).gap(3).items_center().rounded(5).border_1().border_color(t.ansi1)
          .text_size(10.5).font_semibold().text_color(t.ansi1).tooltip("Up, but lost their browser")
          .child(svg("mods/workspace-chrome/x.svg").size(10)).child(`${stale} stale`)))
        .child(div().flex_1())
        .child(div().id("browsers-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(this.loading ? t.working : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh")
          .on_click((_e, cx) => { this.load(cx); cx.notify(); })
          .child(this.loading
            ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900)
            : svg("mods/shepherdr-browsers/refresh.svg").size(13))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("browsers-list").absolute().inset_0().overflow_y_scroll().children(this.daemons.map(row))
          .when(this.daemons.length === 0, (el) => el.child(div().px(14).py(12).text_size(12).text_color(t.dim).child(this.note ?? (this.loading ? "Loading browsers…" : "")))))
        .child(Scrollbar.vertical("browsers-list").absolute().inset_0()));
  }
}
