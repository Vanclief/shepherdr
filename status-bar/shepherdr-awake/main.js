// Keeps this computer from sleeping: always (On), while an agent here is
// working (Agent), or never (Off, the system's own sleep). A cup in the status
// bar shows the mode; click it to pick another.
// It holds a 90-second lock and renews it every minute, so if Herdr quits the
// computer sleeps again normally within a minute and a half:
// - macOS: `caffeinate -i` (idle sleep only: a closed MacBook lid still sleeps
//   it, unless it's on power with an external display).
// - Linux: `systemd-inhibit --what=idle:sleep`.

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, agents, theme, checking, props, shared, setShared, openOverlay, closeOverlay } from "herdr";

const MODES = [
  { id: "on", label: "On", about: "Keep this computer awake continuously" },
  { id: "agent", label: "Agent", about: "Stay awake while an agent is working" },
  { id: "off", label: "Off", about: "Allow normal system sleep behavior" },
];
const LOCK_S = 90;
const RENEW_MS = 60_000;

// Starts a lock in the background and prints its pid.
const LOCK = `if command -v caffeinate >/dev/null; then set -- caffeinate -i -t ${LOCK_S}
else set -- systemd-inhibit --what=idle:sleep --who=Herdr --why="Keep awake" sleep ${LOCK_S}; fi
"$@" </dev/null >/dev/null 2>&1 &
echo $!`;

const mode = () => (MODES.some((m) => m.id === shared("awake.mode")) ? shared("awake.mode") : "off");
// Agents on this computer (other machines' panes are "machine/pane").
const working = () => agents().filter((a) => a.status === "working" && !a.pane.includes("/")).length;

export default class Awake extends View {
  init(_props, cx) {
    if (props()?.menu || checking()) return;
    this.locks = []; // { pid, at } of the locks we started, newest last
    this.tick(cx);
    cx.timer.every(2_000, (cx) => this.tick(cx));
  }

  // Holds or lets go as the mode and the agents say.
  tick(cx) {
    const want = mode() === "on" || (mode() === "agent" && working() > 0);
    const last = this.locks.at(-1)?.at ?? 0;
    if (want && Date.now() - last >= RENEW_MS) this.hold(cx);
    else if (!want && this.locks.length) this.release();
    if (want !== this.held) { this.held = want; cx.notify(); }
  }

  hold(cx) {
    const at = Date.now();
    this.locks.push({ pid: null, at });
    cx.spawn(async () => {
      const r = await exec("/bin/sh", ["-c", LOCK], { timeout: 5_000 }).catch((e) => ({ code: -1, stderr: String(e) }));
      const pid = Number(r.stdout?.trim());
      if (r.code !== 0 || !pid) { console.log(`awake: ${r.stderr}`); return; }
      const lock = this.locks.find((l) => l.at === at);
      if (lock) lock.pid = pid;
      else exec("kill", [String(pid)]).catch(() => {}); // let go while it was starting
    });
  }

  // Ends the locks that may still run (older ones have ended on their own).
  release() {
    const live = this.locks.filter((l) => l.pid && Date.now() - l.at < LOCK_S * 1000).map((l) => String(l.pid));
    this.locks = [];
    if (live.length) exec("kill", live).catch(() => {});
  }

  async close() {
    if (this.locks?.length) this.release();
  }

  render() {
    const t = theme();
    if (props()?.menu) return this.menu(t);
    const m = mode();
    const n = working();
    const tip = m === "on" ? "Keeping this computer awake"
      : m === "off" ? "This computer sleeps as usual"
      : n ? `Awake while ${n === 1 ? "an agent works" : `${n} agents work`}`
      : "Awake while an agent works (none is now)";
    const color = this.held ? t.foreground : t.muted;
    return h_flex().size_full().px(10).items_center().justify_end().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8)
      .child(h_flex().id("awake").gap(5).px(5).h(20).rounded(5).items_center().cursor_pointer().text_color(color)
        .hover((el) => el.bg(t.hover))
        .tooltip(tip)
        .on_click(() => openOverlay({ mod: "shepherdr-awake", kind: "popup", width: 300, height: 40 + MODES.length * 44, props: { menu: true } }))
        .child(svg("mods/shepherdr-awake/cup.svg").size(13).text_color(this.held ? t.ansi3 ?? t.accent : t.muted))
        .child(MODES.find((x) => x.id === m).label));
  }

  // The popup: the three modes, the current one checked.
  menu(t) {
    const m = mode();
    return v_flex().w_full().p(5).bg(t.popover).text_size(11.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Keep computer awake"))
      .children(MODES.map((x) => h_flex()
        .id(`awake-${x.id}`).h(40).px(8).gap(8).items_center().rounded(7).cursor_pointer()
        .when(x.id === m, (el) => el.bg(t.selected))
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("awake.mode", x.id);
          closeOverlay(props().overlay);
        })
        .child(v_flex().flex_1().gap(2)
          .child(div().text_size(12.8).text_color(t.foreground).child(x.label))
          .child(div().text_color(t.dim).child(x.about)))
        .when(x.id === m, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).text_color(t.foreground)))));
  }
}
