import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, spaces, agents, theme, checking, props, shared, setShared, openOverlay, closeOverlay } from "herdr";

// Herdr's workspace-status, reworked: the machine the shown space is on, its
// CPU, RAM, GPU and disk use (in the shepherdr-limits mod's bars), the branch, and how many
// agents need you (only when some do). After the gauges, a cup that keeps this
// computer awake (see below).
// Other machines are read through herdr-core, so they need nothing installed.
// macOS:
// - CPU: busy share of all cores over one second (`top`).
// - RAM: what Activity Monitor calls Memory Used (app + wired + compressed).
// - GPU: the graphics driver's own "Device Utilization %" (`ioreg`), no sudo.
// Linux:
// - CPU: /proc/stat over one second. RAM: MemTotal - MemAvailable.
// - GPU: amdgpu's gpu_busy_percent, else nvidia-smi; no bar without either.
// Both: the disk the home folder is on (`df`), counting as used all that isn't
// available: macOS volumes share one pool, and df's Used is only that volume's.

const EVERY_MS = { local: 5_000, remote: 10_000 };

// Prints one JSON line: {"cpu":41.2,"gpu":5,"used":14000000000,"total":17179869184,"diskFree":336748953600,"diskTotal":494332366848,"swap":"1023.50M"}
const SCRIPT = `
if [ "$(uname)" = Darwin ]; then
  cpu=$(top -l 2 -n 0 -s 1 | awk '/CPU usage/ { idle = $7 } END { sub("%", "", idle); print 100 - idle }')
  gpu=$(ioreg -r -d 1 -c IOAccelerator | grep -o '"Device Utilization %"=[0-9]*' | head -1 | cut -d= -f2)
  used=$(vm_stat | awk '
    /page size of/ { size = $8 }
    /Anonymous pages/ { a = $3 } /Pages purgeable/ { p = $3 }
    /Pages wired down/ { w = $4 } /occupied by compressor/ { c = $5 }
    END { printf "%.0f", (a - p + w + c) * size }')
  total=$(sysctl -n hw.memsize)
  swap=$(sysctl -n vm.swapusage | awk '{ print $6 }')
else
  a=$(head -1 /proc/stat); sleep 1; b=$(head -1 /proc/stat)
  cpu=$(printf '%s\\n%s\\n' "$a" "$b" | awk '{ idle = $5 + $6; all = 0; for (j = 2; j <= NF; j++) all += $j }
    NR == 1 { i1 = idle; a1 = all } NR == 2 { printf "%.1f", 100 * (1 - (idle - i1) / (all - a1)) }')
  gpu=$(cat /sys/class/drm/card*/device/gpu_busy_percent 2>/dev/null | head -1)
  [ -z "$gpu" ] && command -v nvidia-smi >/dev/null &&
    gpu=$(nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits | head -1)
  eval "$(awk '/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ { sub(":", "", $1); print $1 "=" $2 }' /proc/meminfo)"
  total=$((MemTotal * 1024)); used=$(((MemTotal - MemAvailable) * 1024))
  swap="$(((SwapTotal - SwapFree) / 1024)).00M"
fi
diskFree=$(df -kP "$HOME" | awk 'NR == 2 { printf "%.0f", $4 * 1024 }')
diskTotal=$(df -kP "$HOME" | awk 'NR == 2 { printf "%.0f", $2 * 1024 }')
printf '{"cpu":%s,"gpu":%s,"used":%s,"total":%s,"diskFree":%s,"diskTotal":%s,"swap":"%s"}\\n' "\${cpu:-null}" "\${gpu:-null}" "\${used:-null}" "\${total:-null}" "\${diskFree:-null}" "\${diskTotal:-null}" "$swap"`;

// Keep awake: always (On), while an agent on this computer is working (Agent),
// or never (Off, the system's own sleep). It holds a 90-second lock and renews
// it every minute, so if Herdr quits the computer sleeps again normally within
// a minute and a half:
// - macOS: `caffeinate -i` (idle sleep only: a closed MacBook lid still sleeps
//   it, unless it's on power with an external display).
// - Linux: `systemd-inhibit --what=idle:sleep`.
const MODES = [
  { id: "on", label: "On", about: "Keep this computer awake continuously", icon: "cup" },
  { id: "agent", label: "Agent", about: "Stay awake while an agent is working", icon: "bot" },
  { id: "off", label: "Off", about: "Allow normal system sleep behavior", icon: "moon" },
];
const YELLOW = "#e8c547";
const LOCK_S = 90;
const RENEW_MS = 60_000;
// Starts a lock in the background and prints its pid.
const LOCK = `if command -v caffeinate >/dev/null; then set -- caffeinate -i -t ${LOCK_S}
else set -- systemd-inhibit --what=idle:sleep --who=Herdr --why="Keep awake" sleep ${LOCK_S}; fi
"$@" </dev/null >/dev/null 2>&1 &
echo $!`;
const awakeMode = () => (MODES.some((m) => m.id === shared("awake.mode")) ? shared("awake.mode") : "off");
// Agents working on this computer (other machines' panes are "machine/pane").
const workingHere = () => agents().filter((a) => a.status === "working" && !a.pane.includes("/")).length;

const gb = (bytes) => (bytes / 1024 ** 3).toFixed(1);
const diskGb = (bytes) => Math.round(bytes / 1e9); // decimal, as Finder and disk makers count
const shownMachine = () => spaces().find((s) => s.active)?.machine ?? null;

export default class Status extends View {
  init(_props, cx) {
    if (props()?.menu) return; // the keep-awake menu draws only itself
    this.locks = []; // { pid, at } of the keep-awake locks we started, newest last
    if (!checking()) {
      cx.timer.every(2_000, (cx) => this.awake(cx));
      this.awake(cx);
    }
    // This computer's hostname (mini-m4-16g style) in place of "This computer".
    this.host = "This computer";
    cx.spawn(async (cx) => {
      const r = await exec("hostname", ["-s"]).catch(() => null);
      const h = r?.code === 0 ? r.stdout.trim() : "";
      if (h) { this.host = h; cx.notify(); }
    });
    this.stats = new Map(); // machine ("" = this one) -> { stats, at }
    this.busy = false;
    // Ticks often so switching spaces shows the other machine within a second.
    cx.timer.every(1_000, (cx) => this.tick(cx));
    this.tick(cx);
  }

  tick(cx) {
    if (this.busy || checking()) return;
    const machine = shownMachine();
    const last = this.stats.get(machine ?? "")?.at ?? 0;
    if (Date.now() - last < EVERY_MS[machine ? "remote" : "local"]) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", SCRIPT], { on: machine, timeout: 10_000 });
        if (r.code === 0) this.stats.set(machine ?? "", { stats: JSON.parse(r.stdout.trim()), at: Date.now() });
        else console.log(`system: ${machine ?? "here"}: ${r.stderr.trim()}`);
      } catch (e) {
        console.log(`system: ${machine ?? "here"}: ${e}`);
      }
      this.busy = false;
      cx.notify();
    });
  }

  // Holds or lets go of the keep-awake lock as the mode and the agents say.
  awake(cx) {
    const want = awakeMode() === "on" || (awakeMode() === "agent" && workingHere() > 0);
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

  // The cup: the keep-awake mode, in a yellow pill while it keeps this computer awake.
  cup(t) {
    const m = awakeMode();
    const n = workingHere();
    const tip = m === "on" ? "Keeping this computer awake"
      : m === "off" ? "This computer sleeps as usual"
      : n ? `Keeping this computer awake while ${n === 1 ? "an agent works" : `${n} agents work`}`
      : "Keeps this computer awake while an agent works (none is now)";
    const on = this.held;
    return h_flex().id("awake").gap(5).px(7).ml(-7).h(20).rounded(10).items_center().cursor_pointer()
      .when(on, (el) => el.bg(`${YELLOW}1f`)).text_color(on ? YELLOW : t.muted)
      .hover((el) => el.bg(on ? `${YELLOW}33` : t.hover))
      .tooltip(tip)
      .on_click(() => openOverlay({ mod: "shepherdr-status", kind: "popup", width: 300, height: 206, props: { menu: true } }))
      .child(svg("mods/shepherdr-status/cup.svg").size(13))
      .child(MODES.find((x) => x.id === m).label);
  }

  // The keep-awake menu: each mode with its icon, the current one checked.
  menu(t) {
    const m = awakeMode();
    return v_flex().size_full().p(6).gap(2).bg(t.popover)
      .child(h_flex().px(8).pt(4).pb(6).gap(6).items_center().text_size(11).font_medium().text_color(t.dim)
        .child("Keep computer awake"))
      .children(MODES.map((x) => {
        const current = x.id === m;
        const tint = x.id === "off" ? t.muted : YELLOW;
        return h_flex()
          .id(`awake-${x.id}`).h(50).px(8).gap(10).items_center().rounded(8).cursor_pointer()
          .when(current, (el) => el.bg(t.selected))
          .hover((el) => el.bg(t.hover))
          .on_click(() => {
            setShared("awake.mode", x.id);
            closeOverlay(props().overlay);
          })
          .child(div().size(30).flex_none().flex().items_center().justify_center().rounded(7)
            .bg(`${tint}1f`).text_color(tint)
            .child(svg(`mods/shepherdr-status/${x.icon}.svg`).size(15)))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().text_size(12.8).font_medium().text_color(t.foreground).child(x.label))
            .child(div().text_size(11.2).truncate().text_color(t.dim).child(x.about)))
          .when(current, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).flex_none().text_color(t.foreground)));
      }));
  }

  render() {
    const t = theme();
    if (props()?.menu) return this.menu(t);
    const space = spaces().find((s) => s.active);
    const machine = space?.machine ?? null;
    const s = this.stats.get(machine ?? "")?.stats ?? null;
    const where = machine ? ` on ${machine}` : "";
    const tone = (used) => (used >= 90 ? "#f05252" : used >= 75 ? "#f2903d" : used >= 50 ? "#e8c547" : t.foreground);

    const gauge = (name, used, tip) => {
      if (typeof used !== "number") return null;
      const color = tone(used);
      return h_flex().id(name).gap(5).items_center().tooltip(tip)
        .child(div().text_color(t.muted).child(name))
        .child(div().w(26).h(4).rounded(2).bg(t.border)
          .child(div().w(Math.max(1, Math.min(26, (26 * used) / 100))).h(4).rounded(2).bg(color)))
        .child(div().text_color(color).child(`${Math.round(used)}%`));
    };

    const ram = s && s.used && s.total ? (100 * s.used) / s.total : null;
    const disk = s?.diskTotal ? 100 * (1 - s.diskFree / s.diskTotal) : null;
    const swapMb = s ? parseFloat(s.swap) || 0 : 0; // megabytes, e.g. "7699.69M"
    const gauges = s ? [
      gauge("CPU", s.cpu, `CPU ${Math.round(s.cpu)}% busy across all cores${where}`),
      gauge("RAM", ram, `RAM ${gb(s.used)} of ${gb(s.total)} GB used${where}${swapMb > 0 ? `, ${(swapMb / 1024).toFixed(1)} GB swapped out` : ""}`),
      gauge("GPU", s.gpu, `GPU ${s.gpu}% busy${where}`),
      gauge("Disk", disk, `Disk: ${diskGb(s.diskFree)} GB free of ${diskGb(s.diskTotal)} GB${where}`),
    ].filter(Boolean) : [];

    const needs = agents().filter((a) => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(machine ? "server" : "monitor", machine ?? this.host))
      .child(h_flex().gap(14).items_center().children(gauges))
      .child(this.cup(t))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "agent needs" : "agents need"} you`)));
  }
}
