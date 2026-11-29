import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, spaces, agents, theme, checking } from "herdr";

// Herdr's workspace-status, reworked: the machine the shown space is on, its
// CPU, RAM and GPU use (in the shepherdr-limits mod's bars), the branch, and how many
// agents need you (only when some do).
// Other machines are read through herdr-core, so they need nothing installed.
// macOS:
// - CPU: busy share of all cores over one second (`top`).
// - RAM: what Activity Monitor calls Memory Used (app + wired + compressed).
// - GPU: the graphics driver's own "Device Utilization %" (`ioreg`), no sudo.
// Linux:
// - CPU: /proc/stat over one second. RAM: MemTotal - MemAvailable.
// - GPU: amdgpu's gpu_busy_percent, else nvidia-smi; no bar without either.

const EVERY_MS = { local: 5_000, remote: 10_000 };

// Prints one JSON line: {"cpu":41.2,"gpu":5,"used":14000000000,"total":17179869184,"swap":"1023.50M"}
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
printf '{"cpu":%s,"gpu":%s,"used":%s,"total":%s,"swap":"%s"}\\n' "\${cpu:-null}" "\${gpu:-null}" "\${used:-null}" "\${total:-null}" "$swap"`;

const gb = (bytes) => (bytes / 1024 ** 3).toFixed(1);
const shownMachine = () => spaces().find((s) => s.active)?.machine ?? null;

export default class Status extends View {
  init(_props, cx) {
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

  render() {
    const t = theme();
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
    const swapMb = s ? parseFloat(s.swap) || 0 : 0; // megabytes, e.g. "7699.69M"
    const gauges = s ? [
      gauge("CPU", s.cpu, `CPU ${Math.round(s.cpu)}% busy across all cores${where}`),
      gauge("RAM", ram, `RAM ${gb(s.used)} of ${gb(s.total)} GB used${where}${swapMb > 0 ? `, ${(swapMb / 1024).toFixed(1)} GB swapped out` : ""}`),
      gauge("GPU", s.gpu, `GPU ${s.gpu}% busy${where}`),
    ].filter(Boolean) : [];

    const needs = agents().filter((a) => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(machine ? "server" : "monitor", machine ?? this.host))
      .child(h_flex().gap(14).items_center().children(gauges))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "agent needs" : "agents need"} you`)));
  }
}
