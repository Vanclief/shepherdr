// Every subscription (account) of Claude Code, Antigravity and Codex on one
// panel: its plan limits (the readings the limits bar publishes as shared
// "limits.readings") with how fast each one is going, so you can see which
// account has room left and which will run out early.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, readTextFile, theme, checking, shared, props } from "herdr";

const PROVIDERS = [["claude", "Claude", "ansi3", "claude"], ["antigravity", "Antigravity", "accent", "agy"], ["codex", "Codex", "ansi6", "codex"]];
const accountName = (dir) => (dir ? dir.replace(/^.*\/\.[a-z]+-/, "") : "main");
// Names and colors given to accounts, in accounts.json in Herdr's folder:
// { "claude": { "main": { "name": "Personal", "color": "blue" } } }, keyed by the
// account's folder name ("main" for the default one). A color is red, green,
// yellow, blue, purple or cyan from the theme, another theme color, or "#rrggbb".
const COLORS = { red: "ansi1", green: "ansi2", yellow: "ansi3", blue: "ansi4", purple: "ansi5", cyan: "ansi6" };
const readAccounts = () => readTextFile(`${appHome()}/accounts.json`).then((s) => (s ? JSON.parse(s) : {})).catch(() => ({}));
function look(t, accounts, kind, short) {
  const a = accounts?.[kind]?.[short] ?? {};
  const color = !a.color ? null : a.color.startsWith("#") ? a.color : t[COLORS[a.color] ?? a.color] ?? null;
  return { name: a.name ?? short, color };
}
const planName = (plan) => (plan ? plan[0].toUpperCase() + plan.slice(1) : null);
const tone = (t, used) => (used >= 90 ? "#f05252" : used >= 75 ? "#f2903d" : used >= 50 ? "#e8c547" : t.done);
function duration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}
// "Tue 14:05": the day and time a window resets.
function when(seconds) {
  const d = new Date(seconds * 1000);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}
// A window's length from its name ("5h", "7d"), in seconds.
function length(period) {
  const m = /^(\d+)([hd])$/.exec(period ?? "");
  return m ? Number(m[1]) * (m[2] === "d" ? 86400 : 3600) : null;
}
// Where an even pace would be by now (0-1), and when the window runs out at the
// pace so far, if that's before it resets. Only for windows of a day or more,
// and once 15% of it has gone by: before that, or in five hours, it's noise.
function pace(w, now) {
  const len = length(w.period);
  if (!len || w.resetsAt == null || w.resetsAt <= now) return null;
  const left = w.resetsAt - now, gone = Math.min(1, Math.max(0, 1 - left / len));
  if (len < 86400 || gone < 0.15 || w.used <= 0) return { gone, out: null };
  const out = (100 - w.used) / (w.used / (gone * len));
  return { gone, out: out < left ? out : null };
}

export default class Usage extends View {
  init(_props, cx) {
    // props().demo = { readings }: made-up data for screenshots.
    this.demo = props()?.demo ?? null;
    if (checking() || this.demo) return;
    this.load(cx);
    cx.timer.every(60_000, (cx) => this.load(cx));
  }

  load(cx) {
    cx.spawn(async (cx) => {
      this.accounts = await readAccounts();
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const readings = this.demo?.readings ?? shared("limits.readings") ?? {};
    const now = Date.now() / 1000;

    // One line per limit window: what it is, how full, a tick where an even pace
    // would be, and when it resets, or "out in" when it runs out first at this pace.
    const limit = (label, w, id) => {
      const over = w.resetsAt != null && w.resetsAt <= now;
      const used = over ? 0 : w.used, color = tone(t, used);
      const p = over ? null : pace(w, now);
      const out = p?.out ?? null, outColor = out != null && out < 86400 ? "#f05252" : "#f2903d";
      const resets = w.resetsAt == null ? "" : over ? "reset" : duration(w.resetsAt - now);
      const row = h_flex().h(18).gap(8).items_center().text_size(11.5)
        .child(div().w(68).flex_none().truncate().text_color(t.muted).child(label))
        .child(div().flex_1().h(5).relative().rounded(3).bg(t.border)
          .child(div().h_full().rounded(3).bg(color).w(`${Math.max(1, Math.min(100, used))}%`))
          .when(p != null, (el) => el.child(div().absolute().top(-3).h(11).w(2).rounded(1).bg(t.foreground)
            .left(`${Math.min(99, p.gone * 100)}%`))))
        .child(div().w(34).flex_none().text_right().text_color(color).child(`${Math.round(used)}%`))
        // When it resets, as plainly as the %: "resets" and the time left, in the foreground color.
        .child(h_flex().id(id).w(92).flex_none().gap(4).justify_end().items_baseline()
          .when(w.resetsAt != null && !over, (el) => el.tooltip(`Resets ${when(w.resetsAt)}`))
          .when(Boolean(resets) && !over, (el) => el.child(div().text_size(10.5).text_color(t.dim).child("resets")))
          .child(div().font_medium().text_color(t.foreground).child(resets)));
      // When it runs out before it resets: a line under the bar.
      return out == null ? row : v_flex().child(row)
        .child(div().pl(76).text_size(11).text_color(outColor).child(`out in ${duration(out)} at this pace`));
    };
    const limits = (reading, key) => (reading?.pools ?? []).flatMap((pool, i) => pool.windows
      .filter((w) => typeof w?.used === "number")
      .map((w, j) => limit([pool.name, w.period].filter(Boolean).join(" "), w, `limit-${key}-${i}-${j}`)));

    const card = (tint, key, reading, shown, kind) => {
      const account = look(t, this.accounts, kind, accountName(key));
      const rows = limits(reading, `${kind}-${key}`);
      // The account the bottom bar shows has a border in its own color.
      const color = account.color ?? tint;
      return v_flex().px(12).py(10).gap(7).rounded(9).border_1().border_color(shown ? color : t.border)
        .when(shown, (el) => el.bg(`${color}12`))
        .child(h_flex().items_center().gap(7)
          .when(Boolean(account.color), (el) => el.child(div().size(8).rounded(4).bg(account.color)))
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child(account.name))
          .when(Boolean(planName(reading?.plan)), (el) => el.child(div().text_size(11).text_color(t.dim).child(planName(reading.plan)))))
        .child(v_flex().gap(3).children(rows)
          .when(!rows.length, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("No limits read yet"))));
    };

    const section = ([tool, name, tintName, kind]) => {
      const tint = t[tintName] ?? t.accent;
      const read = kind === "agy" ? (readings.agy ? { "": readings.agy } : {}) : readings[kind] ?? {};
      const keys = Object.keys(read).sort();
      if (!keys.length) return null;
      const shownKey = keys.includes(shared(`limits.account.${kind}`) ?? "") ? shared(`limits.account.${kind}`) ?? "" : keys[0];
      return v_flex().gap(6)
        .child(h_flex().px(2).gap(7).items_center()
          .child(div().size(8).rounded(4).bg(tint))
          .child(div().flex_1().text_size(12).font_semibold().text_color(t.muted).child(name)))
        .children(keys.map((k) => card(tint, k, read[k], keys.length > 1 && k === shownKey, kind)));
    };

    const sections = PROVIDERS.map(section).filter(Boolean);
    return v_flex().id("usage").size_full().when(Boolean(this.demo), (el) => el.w(400).h(1040)).min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("Subscriptions")))
      .child(v_flex().id("usage-list").flex_1().min_h(0).overflow_y_scroll().p(10).gap(14)
        .children(sections)
        .when(!sections.length, (el) => el.child(div().p(4).text_size(12).text_color(t.dim)
          .child("No limits read yet: the limits status bar reads them"))));
  }
}
