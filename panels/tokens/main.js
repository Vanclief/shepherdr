// Tokens used by Claude Code, Antigravity and Codex on this computer, from
// their own logs (tokens.py): one period at a time, with each tool's split
// into new input, cache reads and output, and its last 14 days as bars.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, appHome, theme, checking } from "herdr";

const TOOLS = [["claude", "Claude", "ansi3"], ["antigravity", "Antigravity", "accent"], ["codex", "Codex", "ansi6"]];
const PERIODS = [["today", "Today"], ["week", "7 days"], ["month", "30 days"], ["all", "All time"]];
const sum = (row) => row[0] + row[1] + row[2];
const fmt = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 1 : 2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
  : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n);

export default class Tokens extends View {
  init(_props, cx) {
    this.data = null;
    this.note = null;
    this.loading = false;
    this.period = localStorage.getItem("period") ?? "week";
    if (checking()) return;
    this.load(cx);
    cx.timer.every(5 * 60_000, (cx) => this.load(cx));
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(`${appHome()}/mods/tokens/tokens.py`, [], { timeout: 300_000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "tokens.py failed");
        this.data = JSON.parse(r.stdout);
        this.note = null;
      } catch (e) {
        this.note = String(e.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const d = this.data;
    const rows = d ? TOOLS.map(([key, name, tint]) => ({ key, name, tint: t[tint] ?? t.accent, ...d[key] })) : [];
    const max = Math.max(1, ...rows.map((r) => sum(r[this.period])));
    const all = rows.reduce((n, r) => n + sum(r[this.period]), 0);

    const pill = ([key, label]) => div().id(`period-${key}`).h(24).px(9).flex().items_center().rounded(6).cursor_pointer()
      .text_size(11.5).bg(this.period === key ? t.selected : t.background).text_color(this.period === key ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.period = key; localStorage.setItem("period", key); cx.notify(); })
      .child(label);

    const split = (label, n, color) => h_flex().gap(4).items_center()
      .child(div().size(6).rounded(3).bg(color))
      .child(div().text_color(t.muted).child(label))
      .child(div().text_color(t.foreground).child(fmt(n)));

    const tool = (r) => {
      const now = r[this.period], days = r.daily.map(sum), top = Math.max(1, ...days);
      return v_flex().px(12).py(11).gap(7).rounded(9).border_1().border_color(t.border)
        .child(h_flex().items_center().gap(8)
          .child(div().size(8).rounded(4).bg(r.tint))
          .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child(r.name))
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(fmt(sum(now)))))
        // Share of the busiest tool in this period.
        .child(div().h(4).w_full().rounded(2).bg(t.border)
          .child(div().h_full().rounded(2).bg(r.tint).w(`${(sum(now) / max) * 100}%`)))
        .child(h_flex().gap(10).text_size(11).flex_wrap()
          .child(split("input", now[0], t.foreground))
          .child(split("cache", now[1], t.dim))
          .child(split("output", now[2], r.tint)))
        // The last 14 days, oldest first; today is the last bar.
        .child(h_flex().h(26).gap(2).items_end()
          .children(days.map((n, i) => div().flex_1().rounded(1).bg(i === days.length - 1 ? r.tint : `${r.tint}66`)
            .h(n ? Math.max(2, Math.round((n / top) * 26)) : 1))));
    };

    return v_flex().id("tokens").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("Tokens"))
        .when(Boolean(d), (el) => el.child(div().text_size(12).text_color(t.muted).child(fmt(all))))
        .child(div().flex_1())
        .child(div().id("tokens-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_size(13).text_color(this.loading ? t.working : t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.load(cx); cx.notify(); }).child("↻")))
      .child(h_flex().px(10).pt(10).gap(4).children(PERIODS.map(pill)))
      .child(v_flex().id("tokens-list").flex_1().min_h(0).overflow_y_scroll().p(10).gap(8)
        .children(rows.map(tool))
        .when(!d, (el) => el.child(div().p(4).text_size(12).text_color(t.dim)
          .child(this.note ?? "Reading the logs… the first time takes about half a minute")))
        .when(Boolean(d), (el) => el.child(div().px(2).text_size(10.5).text_color(t.dim)
          .child("Input includes cache writes. Bars: the last 14 days."))));
  }
}
