import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, theme, checking } from "herdr";

// CPU, GPU and RAM use of this Mac, with the same bars as the limits mod.
// - CPU: busy share of all cores over one second (`top`).
// - GPU: the graphics driver's own "Device Utilization %" (`ioreg`), no sudo.
// - RAM: what Activity Monitor calls Memory Used (app + wired + compressed).

const EVERY_MS = 5_000;

// Prints one JSON line: {"cpu":41.2,"gpu":5,"used":14000000000,"total":17179869184,"swap":"1023.50M"}
const SCRIPT = `
cpu=$(top -l 2 -n 0 -s 1 | awk '/CPU usage/ { idle = $7 } END { sub("%", "", idle); print 100 - idle }')
gpu=$(ioreg -r -d 1 -c IOAccelerator | grep -o '"Device Utilization %"=[0-9]*' | head -1 | cut -d= -f2)
used=$(vm_stat | awk '
  /page size of/ { size = $8 }
  /Anonymous pages/ { a = $3 } /Pages purgeable/ { p = $3 }
  /Pages wired down/ { w = $4 } /occupied by compressor/ { c = $5 }
  END { printf "%.0f", (a - p + w + c) * size }')
total=$(sysctl -n hw.memsize)
swap=$(sysctl -n vm.swapusage | awk '{ print $6 }')
printf '{"cpu":%s,"gpu":%s,"used":%s,"total":%s,"swap":"%s"}\\n' "\${cpu:-null}" "\${gpu:-null}" "\${used:-null}" "\${total:-null}" "$swap"`;

const gb = (bytes) => (bytes / 1024 ** 3).toFixed(1);

export default class System extends View {
  init(_props, cx) {
    this.stats = null;
    this.busy = false;
    cx.timer.every(EVERY_MS, (cx) => this.refresh(cx));
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.busy || checking()) return;
    this.busy = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/sh", ["-c", SCRIPT], { timeout: 10_000 });
        if (r.code === 0) this.stats = JSON.parse(r.stdout.trim());
      } catch (e) {
        console.log(`system: ${e}`);
      }
      this.busy = false;
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const s = this.stats;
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
    const swapMb = s ? parseFloat(s.swap) || 0 : 0; // sysctl reports megabytes, e.g. "7699.69M"
    const gauges = s ? [
      gauge("CPU", s.cpu, `CPU ${Math.round(s.cpu)}% busy across all cores`),
      gauge("GPU", s.gpu, `GPU ${s.gpu}% busy`),
      gauge("RAM", ram, `RAM ${gb(s.used)} of ${gb(s.total)} GB used${swapMb > 0 ? `, ${(swapMb / 1024).toFixed(1)} GB swapped out` : ""}`),
    ].filter(Boolean) : [];

    return h_flex().id("root").size_full().pl(4).pr(14).gap(14).items_center().justify_end()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8)
      .children(gauges);
  }
}
