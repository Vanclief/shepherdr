// What PersonalOS holds, to read: processes, rules, beliefs, values, decisions,
// notes and the log. Top to bottom it goes from what you do, to why, to what
// happened. Click a row to see what it rests on and what rests on it; click one
// of those to go to it. A Markdown note opens in a reader window
// (shepherdr-personalos-note); an HTML one opens in the browser, because a mod
// cannot draw a web page. Nothing is changed from here: changes come from
// agents and wait in the shepherdr-personalos card.
//
// PersonalOS is a local server (github.com/vanclief/personalos), asked every
// five seconds at props().url, else http://localhost:8080.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { theme, props, checking, exec, openOverlay, window } from "herdr";

const url = () => props()?.url ?? "http://localhost:8080";
const icon = (name) => `mods/shepherdr-personalos-panel/${name}.svg`;

async function get(path) {
  let r;
  try {
    r = await fetch(url() + path);
  } catch {
    throw new Error(`No answer from ${url()}`);
  }
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

// In the order they are listed. `prefix`: how the IDs of that kind start (rule_3).
const KINDS = [
  { key: "processes", prefix: "proc", label: "Processes", icon: "process" },
  { key: "rules", prefix: "rule", label: "Rules", icon: "rule" },
  { key: "beliefs", prefix: "bel", label: "Beliefs", icon: "belief" },
  { key: "values", prefix: "val", label: "Values", icon: "value" },
  { key: "decisions", prefix: "dec", label: "Decisions", icon: "decision" },
  { key: "notes", prefix: "note", label: "Notes", icon: "note" },
  { key: "log", prefix: "log", label: "Log", icon: "log" },
];
const kindOf = (id) => KINDS.find((k) => id.startsWith(`${k.prefix}_`))?.key;
// What a record is called, whatever its kind.
const NAME_KEYS = ["statement", "name", "title", "text"];
const nameOf = (x) => x[NAME_KEYS.find((k) => x[k])] ?? x.id;
// The log shows this many of its newest entries until asked for all.
const LOG_SHOWN = 50;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");
const day = (iso) => `${MONTHS[new Date(iso).getMonth()]} ${new Date(iso).getDate()}`;
const clock = (at) => `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}`;
const when = (iso) => (new Date(iso).toDateString() === new Date().toDateString() ? clock(iso) : `${day(iso)} ${clock(iso)}`);
const count = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

// A rule to look at again: a belief it rests on was rejected.
const rejected = (rule, d) => rule.belief_ids.filter((id) => d.beliefs.find((b) => b.id === id)?.status === "rejected");

// The dim line under a record's name.
function facts(kind, x) {
  switch (kind) {
    case "processes": return `${count(x.steps.length, "step")} · ${count(x.rule_ids.length, "rule")}`;
    case "rules": {
      const parts = [[x.belief_ids, "belief"], [x.value_ids, "value"], [x.decision_ids, "decision"]].filter(([ids]) => ids.length);
      return parts.length ? parts.map(([ids, one]) => count(ids.length, one)).join(" · ") : "rests on nothing";
    }
    case "beliefs": return `${x.confidence} confidence`;
    case "values": return x.description;
    case "decisions": return day(x.created_at);
    case "notes": return `${x.format} · ${day(x.created_at)}`;
    default: return "";
  }
}

// What an open record shows: labelled lines, some of them other records to go to.
// `d`: everything PersonalOS holds. The labels are the approval card's.
function detail(kind, x, d) {
  const link = (y) => ({ text: nameOf(y), id: y.id, status: y.status });
  const pick = (ids, list) => ids.map((id) => list.find((y) => y.id === id)).filter(Boolean).map(link);
  const text = (label, value) => ({ label, lines: value ? [{ text: value }] : [] });
  switch (kind) {
    case "processes": return [
      text("when", x.trigger),
      { label: "steps", lines: x.steps.map((step, i) => ({ text: `${i + 1}. ${step}` })) },
      text("done", x.done),
      { label: "rules", lines: pick(x.rule_ids, d.rules) },
    ];
    case "rules": return [
      { label: "rests on", lines: pick(x.belief_ids, d.beliefs) },
      { label: "wants", lines: pick(x.value_ids, d.values) },
      { label: "precedent", lines: pick(x.decision_ids, d.decisions) },
      { label: "used by", lines: d.processes.filter((p) => p.rule_ids.includes(x.id)).map(link) },
    ];
    case "beliefs": return [
      text("evidence", x.evidence),
      { label: "holds up", lines: d.rules.filter((r) => r.belief_ids.includes(x.id)).map(link) },
    ];
    case "values": return [
      { label: "wanted by", lines: d.rules.filter((r) => r.value_ids.includes(x.id)).map(link) },
    ];
    case "decisions": return [
      text("context", x.context),
      text("choice", x.choice),
      text("reason", x.reason),
      // No outcome yet is a fact about a decision, so its line stays.
      text("outcome", x.outcome || "—"),
      { label: "led to", lines: d.rules.filter((r) => r.decision_ids.includes(x.id)).map(link) },
    ];
    default: return [];
  }
}

export default class PersonalOSPanel extends View {
  init(_props, cx) {
    this.data = null;
    // Changes waiting in the approval card.
    this.waiting = 0;
    this.error = null;
    // When PersonalOS last answered.
    this.at = null;
    this.signature = "";
    this.loading = false;
    this.open = {};
    this.folded = {};
    try {
      this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}");
    } catch {
      // Nothing folded.
    }
    // The record last gone to, marked until another is.
    this.target = null;
    // Where the list should scroll once it is drawn: a kind or a record.
    this.jump = null;
    this.allLog = false;
    this.scroll = ScrollHandle.new();
    if (checking()) return;
    cx.timer.every(5000, (cx) => {
      if (window()?.visible) this.load(cx);
    });
    this.load(cx);
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      let data = this.data, waiting = this.waiting, error = null;
      try {
        const lists = await Promise.all([...KINDS.map((k) => get(`/${k.key}`)), get("/approvals?status=pending")]);
        waiting = lists.pop().length;
        data = Object.fromEntries(KINDS.map((k, i) => [k.key, lists[i]]));
      } catch (e) {
        error = String(e.message ?? e);
      }
      this.loading = false;
      if (!error) this.at = Date.now();
      const signature = JSON.stringify([data, waiting, error]);
      if (signature === this.signature) return;
      this.signature = signature;
      this.data = data;
      this.waiting = waiting;
      this.error = error;
      cx.notify();
    });
  }

  fold(cx, kind) {
    this.folded[kind] = !this.folded[kind];
    localStorage.setItem("folded", JSON.stringify(this.folded));
    cx.notify();
  }

  // Shows a kind ("rules") or one record ("rule_3"): unfolded, opened, scrolled to.
  go(cx, id) {
    const kind = KINDS.some((k) => k.key === id) ? id : kindOf(id);
    if (!kind) return;
    if (this.folded[kind]) this.fold(cx, kind);
    if (id !== kind) {
      this.open[id] = true;
      this.target = id;
      if (kind === "log") this.allLog = true;
    }
    this.jump = id;
    cx.notify();
  }

  press(cx, kind, x) {
    if (kind === "notes") {
      // A page with styles and scripts needs a browser; Markdown is drawn here.
      if (x.format === "html") exec("open", [x.file]);
      else openOverlay({ mod: "shepherdr-personalos-note", kind: "window", key: "personalos-note", width: 760, height: 0.8, props: { id: x.id, url: url() } });
      return;
    }
    this.open[x.id] = !this.open[x.id];
    if (this.target === x.id) this.target = null;
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const d = this.data;
    const stale = Boolean(d && this.error);

    // A belief's status, as PersonalOS words it: held is settled, a hypothesis is still open.
    const pill = (status) => div().flex_none().px(5).rounded(4).border_1().text_size(10.5)
      .border_color(status === "held" ? t.done : t.dim).text_color(status === "held" ? t.done : status === "rejected" ? t.dim : t.muted)
      .when(status === "hypothesis", (el) => el.border_dashed())
      .child(status);
    const name = (x) => div().flex_1().min_w(0).when(x.status === "rejected", (el) => el.line_through().text_color(t.dim)).child(x.text ?? nameOf(x));

    const line = (owner) => (l, i) => {
      const el = h_flex().gap(6).items_start().when(Boolean(l.status), (el) => el.child(pill(l.status))).child(name(l));
      if (!l.id) return el.text_color(t.muted);
      return el.id(`go-${owner}-${i}`).rounded(5).cursor_pointer().text_color(t.foreground).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.go(cx, l.id))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(l.id));
    };
    const section = (owner) => ({ label, lines }) => h_flex().gap(8).items_start().text_size(12)
      .child(div().w(62).flex_none().text_color(t.dim).child(label))
      .child(v_flex().flex_1().min_w(0).gap(3).children(lines.map(line(`${owner}-${label}`))));

    const record = (kind, x) => {
      const note = kind === "notes";
      const open = Boolean(this.open[x.id]);
      const sections = open ? detail(kind, x, d).filter((s) => s.lines.length) : [];
      const sub = facts(kind, x);
      const revisit = kind === "rules" ? rejected(x, d) : [];
      return v_flex().id(`record-${x.id}`).flex_none().rounded(7)
        .when(this.target === x.id, (el) => el.bg(t.selected))
        .child(h_flex().id(`head-${x.id}`).px(8).py(6).gap(7).items_start().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
          .when(note, (el) => el.tooltip(x.format === "html" ? "Opens in the browser" : "Opens in a reader"))
          .on_click((_e, cx) => this.press(cx, kind, x))
          .child(div().pt(3).flex_none().child(svg(icon(note ? "external" : open ? "chevron-down" : "chevron")).size(12).text_color(t.dim)))
          .child(v_flex().flex_1().min_w(0).gap(2)
            .child(h_flex().gap(6).items_start().text_size(13)
              .when(Boolean(x.status), (el) => el.child(div().pt(1).child(pill(x.status))))
              .child(name(x)))
            .when(Boolean(sub), (el) => el.child(div().text_size(11.5).text_color(t.dim).when(!open, (el) => el.truncate()).child(sub)))
            // Yours to settle: the one amber mark a record can carry.
            .when(revisit.length > 0, (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(`revisit · ${revisit.join(", ")} rejected`))))
          .child(div().pt(2).flex_none().text_size(10.5).text_color(t.dim).child(x.id)))
        .when(sections.length > 0, (el) => el.child(v_flex().pl(27).pr(8).pt(2).pb(9).gap(7).children(sections.map(section(x.id)))));
    };

    const entry = (e) => h_flex().id(`record-${e.id}`).flex_none().px(8).py(5).gap(8).items_start().rounded(7)
      .when(this.target === e.id, (el) => el.bg(t.selected))
      .child(div().w(78).flex_none().pt(1).text_size(11).text_color(t.dim).child(when(e.created_at)))
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.muted).child(e.text));

    const header = (kind, n, mark) => h_flex().id(`group-${kind.key}`).flex_none().h(28).px(8).gap(7).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.fold(cx, kind.key))
      .child(svg(icon(this.folded[kind.key] ? "chevron" : "chevron-down")).size(12).flex_none().text_color(t.dim))
      .child(svg(icon(kind.icon)).size(14).flex_none().text_color(t.muted))
      .child(div().text_size(12).font_semibold().text_color(t.muted).child(kind.label))
      .child(div().text_size(11).text_color(t.dim).child(String(n)))
      .child(div().flex_1())
      .when(Boolean(mark), (el) => el.child(div().flex_none().text_size(11).text_color(t.blocked).child(mark)));

    // The list's direct children in order, and where each kind and record is among them.
    const rows = [], place = {};
    const put = (id, el) => {
      place[id] = rows.length;
      rows.push(el);
    };
    for (const kind of d ? KINDS : []) {
      const all = d[kind.key];
      const revisits = kind.key === "rules" ? all.filter((r) => rejected(r, d).length).length : 0;
      put(kind.key, header(kind, all.length, revisits ? `${revisits} to revisit` : null));
      if (this.folded[kind.key]) continue;
      if (kind.key !== "log") {
        for (const x of all) put(x.id, record(kind.key, x));
        continue;
      }
      // Newest first.
      const newest = [...all].reverse();
      for (const e of this.allLog ? newest : newest.slice(0, LOG_SHOWN)) put(e.id, entry(e));
      if (!this.allLog && all.length > LOG_SHOWN) {
        rows.push(div().id("log-all").flex_none().px(8).py(5).rounded(7).cursor_pointer().text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.allLog = true; cx.notify(); }).child(`${LOG_SHOWN} of ${all.length} · show all`));
      }
    }
    if (this.jump !== null && place[this.jump] !== undefined) {
      this.scroll.scroll_to_item(place[this.jump]);
      this.jump = null;
    }

    const total = (kind) => {
      const n = d[kind.key].length;
      return h_flex().id(`total-${kind.key}`).h(24).px(6).gap(4).flex_none().items_center().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(kind.label).on_click((_e, cx) => this.go(cx, kind.key))
        .child(svg(icon(kind.icon)).size(14).text_color(t.muted))
        .child(div().text_size(11.5).text_color(n ? t.foreground : t.dim).child(String(n)));
    };

    return v_flex().id("personalos-panel").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("PersonalOS"))
        .when(this.waiting > 0, (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(`${this.waiting} waiting`)))
        .child(div().flex_1())
        .when(stale, (el) => el.child(div().text_size(11).text_color(t.blocked).child(`stale since ${clock(this.at)}`)))
        .child(div().id("personalos-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_size(13).text_color(this.loading ? t.working : t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.load(cx); cx.notify(); }).child("↻")))
      .when(Boolean(d), (el) => el.child(h_flex().h(36).flex_none().px(8).items_center().justify_between().border_b(1).border_color(t.border).children(KINDS.map(total))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("personalos-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6).gap(1)
          .when(stale, (el) => el.opacity(0.55))
          .children(rows)
          .when(!d, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error ?? "Asking PersonalOS…"))))
        .child(Scrollbar.vertical("personalos-list").absolute().inset_0()));
  }
}
