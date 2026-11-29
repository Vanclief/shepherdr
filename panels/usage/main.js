// Every subscription (account) of Claude Code, Antigravity and Codex on one
// panel: its plan limits (the readings the limits bar publishes as shared
// "limits.readings") with how fast each one is going, and its share of the
// provider's use (usage.py, from the logs on this computer), so you can see
// which account has room left, which will run out early, and which you use.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, appHome, readTextFile, theme, checking, shared, props } from "herdr";

const PROVIDERS = [["claude", "Claude", "ansi3", "claude"], ["antigravity", "Antigravity", "accent", "agy"], ["codex", "Codex", "ansi6", "codex"]];
const PERIODS = [["today", "Today"], ["week", "7 days"], ["month", "30 days"], ["all", "All time"]];
const EMPTY = { today: [0, 0, 0], week: [0, 0, 0], month: [0, 0, 0], all: [0, 0, 0], daily: Array(14).fill([0, 0, 0]) };

// Input (with cache writes) and output: the work done. Cache reads are left out;
// they are most of the tokens and only grow with how long a conversation gets.
const work = (row) => row[0] + row[2];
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
    this.usage = null;
    this.note = null;
    this.loading = false;
    this.period = localStorage.getItem("period") ?? "week";
    // props().demo = { usage, readings }: made-up data for screenshots.
    this.demo = props()?.demo ?? null;
    if (this.demo) this.usage = this.demo.usage;
    if (checking() || this.demo) return;
    this.load(cx);
    cx.timer.every(5 * 60_000, (cx) => this.load(cx));
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        this.accounts = await readAccounts();
        const r = await exec(`${appHome()}/mods/usage/usage.py`, [], { timeout: 300_000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop() || "usage.py failed");
        this.usage = JSON.parse(r.stdout);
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
    const readings = this.demo?.readings ?? shared("limits.readings") ?? {};
    const now = Date.now() / 1000;
    const period = this.period;

    const pill = ([key, label]) => div().id(`period-${key}`).h(24).px(9).flex().items_center().rounded(6).cursor_pointer()
      .text_size(11.5).bg(period === key ? t.selected : t.background).text_color(period === key ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.period = key; localStorage.setItem("period", key); cx.notify(); })
      .child(label);

    // One line per limit window: what it is, how full, a tick where an even pace
    // would be, and when it resets, or "out in" when it runs out first at this pace.
    const limit = (label, w, id) => {
      const over = w.resetsAt != null && w.resetsAt <= now;
      const used = over ? 0 : w.used, color = tone(t, used);
      const p = over ? null : pace(w, now);
      const out = p?.out ?? null, outColor = out != null && out < 86400 ? "#f05252" : "#f2903d";
      const resets = w.resetsAt == null ? "" : over ? "reset" : duration(w.resetsAt - now);
      return h_flex().h(18).gap(8).items_center().text_size(11.5)
        .child(div().w(68).flex_none().truncate().text_color(t.muted).child(label))
        .child(div().flex_1().h(5).relative().rounded(3).bg(t.border)
          .child(div().h_full().rounded(3).bg(color).w(`${Math.max(1, Math.min(100, used))}%`))
          .when(p != null, (el) => el.child(div().absolute().top(-3).h(11).w(2).rounded(1).bg(t.foreground)
            .left(`${Math.min(99, p.gone * 100)}%`))))
        .child(div().w(34).flex_none().text_right().text_color(color).child(`${Math.round(used)}%`))
        .child(div().id(id).w(78).flex_none().text_right().text_color(out != null ? outColor : t.dim)
          .when(out != null, (el) => el.tooltip(`At this pace it runs out in ${duration(out)}; it resets in ${resets}`))
          .child(out != null ? `out in ${duration(out)}` : resets));
    };
    const limits = (reading, key) => (reading?.pools ?? []).flatMap((pool, i) => pool.windows
      .filter((w) => typeof w?.used === "number")
      .map((w, j) => limit([pool.name, w.period].filter(Boolean).join(" "), w, `limit-${key}-${i}-${j}`)));

    const card = (tint, key, reading, use, share, shown, kind) => {
      const account = look(t, this.accounts, kind, accountName(key));
      const days = use.daily.map(work), top = Math.max(1, ...days);
      const rows = limits(reading, `${kind}-${key}`);
      return v_flex().px(12).py(10).gap(7).rounded(9).border_1().border_color(shown ? `${tint}88` : t.border)
        .child(h_flex().items_center().gap(7)
          .when(Boolean(account.color), (el) => el.child(div().size(8).rounded(4).bg(account.color)))
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child(account.name))
          .when(Boolean(planName(reading?.plan)), (el) => el.child(div().text_size(11).text_color(t.dim).child(planName(reading.plan))))
          .when(shown, (el) => el.child(div().px(6).h(16).flex().items_center().rounded(8).bg(`${tint}26`).text_size(10).text_color(tint).child("in bar")))
          .child(div().flex_1())
          .when(share != null, (el) => el.child(div().text_size(15).font_semibold().text_color(share ? t.foreground : t.dim).child(`${share}%`))))
        .child(v_flex().gap(3).children(rows)
          .when(!rows.length, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("No limits read yet"))))
        // The last 14 days, oldest first; today is the last bar.
        .child(h_flex().h(22).gap(2).items_end()
          .children(days.map((n, i) => div().flex_1().rounded(1).bg(i === days.length - 1 ? tint : `${tint}66`)
            .h(n ? Math.max(2, Math.round((n / top) * 22)) : 1))));
    };

    const section = ([tool, name, tintName, kind]) => {
      const tint = t[tintName] ?? t.accent;
      const used = this.usage?.[tool] ?? {};
      const read = kind === "agy" ? (readings.agy ? { "": readings.agy } : {}) : readings[kind] ?? {};
      const keys = [...new Set([...Object.keys(read), ...Object.keys(used)])].sort();
      if (!keys.length) return null;
      const total = keys.reduce((n, k) => n + work((used[k] ?? EMPTY)[period]), 0);
      const shownKey = keys.includes(shared(`limits.account.${kind}`) ?? "") ? shared(`limits.account.${kind}`) ?? "" : keys[0];
      return v_flex().gap(6)
        .child(h_flex().px(2).gap(7).items_center()
          .child(div().size(8).rounded(4).bg(tint))
          .child(div().flex_1().text_size(12).font_semibold().text_color(t.muted).child(name)))
        .children(keys.map((k) => {
          const use = used[k] ?? EMPTY;
          const share = keys.length > 1 && total ? Math.round((work(use[period]) / total) * 100) : null;
          return card(tint, k, read[k], use, share, keys.length > 1 && k === shownKey, kind);
        }));
    };

    return v_flex().id("usage").size_full().when(Boolean(this.demo), (el) => el.w(400).h(1040)).min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("Subscriptions"))
        .child(div().flex_1())
        .child(div().id("usage-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_size(13).text_color(this.loading ? t.working : t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.load(cx); cx.notify(); }).child("↻")))
      .child(h_flex().px(10).pt(10).gap(4).children(PERIODS.map(pill)))
      .child(v_flex().id("usage-list").flex_1().min_h(0).overflow_y_scroll().p(10).gap(14)
        .children(PROVIDERS.map(section).filter(Boolean))
        .when(!this.usage, (el) => el.child(div().p(4).text_size(12).text_color(t.dim)
          .child(this.note ?? "Reading the logs… the first time takes about half a minute")))
        .when(Boolean(this.usage), (el) => el.child(div().px(2).text_size(10.5).text_color(t.dim)
          .child("Limits as the bottom bar last read them. The tick is where an even pace would be; \"out in\": at this pace it runs out before it resets. % is each account's share of the provider's use in the period, and the bars are its last 14 days: input and output tokens in this computer's logs, without cache reads."))));
  }
}
