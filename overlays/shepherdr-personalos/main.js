// The changes agents ask PersonalOS for, each waiting for a decision. An agent
// connected to PersonalOS over MCP can read at once, but a change (a new rule,
// a belief's status) is queued there until it is approved or rejected here.
// Made to float: with nothing waiting it draws nothing.
//
// PersonalOS is a local server (github.com/vanclief/personalos), asked every
// two seconds at props().url, else http://localhost:8080.
// Keys: `shepherdr-personalos.approve` and `.reject` decide the oldest one.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, props, checking, notify, playSound, nextCommand } from "herdr";

const url = () => props()?.url ?? "http://localhost:8080";

async function get(path) {
  const r = await fetch(url() + path);
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return r.json();
}

// "POST /rules" and the like, as what the agent wants.
const TITLES = {
  "POST values": "New value",
  "POST beliefs": "New belief",
  "PATCH beliefs": "Change belief",
  "POST rules": "New rule",
  "POST processes": "New process",
  "POST decisions": "New decision",
  "PUT decisions": "Outcome of decision",
  "POST log": "New log entry",
  "POST notes": "New note",
};
// The order fields read in, whatever order they arrive in: what it is, then what it rests on.
const ORDER = ["format", "body", "description", "trigger", "steps", "done", "context", "choice", "reason", "outcome", "status", "confidence", "evidence", "belief_ids", "value_ids", "decision_ids", "rule_ids"];
const LABELS = { body: "text", belief_ids: "rests on", value_ids: "wants", decision_ids: "precedent", rule_ids: "rules", trigger: "when" };
// What a value, belief, rule, process, decision or log entry is called.
const NAME_KEYS = ["statement", "name", "title", "text"];
const nameOf = (thing) => thing?.[NAME_KEYS.find((k) => thing?.[k])] ?? null;
// A note's text can be a whole page: its size and first line stand for it.
function brief(text) {
  const first = text.trim().split("\n")[0];
  const size = text.length < 1024 ? `${text.length} characters` : `${Math.round(text.length / 1024)} KB`;
  return `${size} · ${first.length > 70 ? `${first.slice(0, 70)}…` : first}`;
}

// A request as a title, the thing it is about, and the fields it sets.
// `things`: what PersonalOS holds now, by id, to say what an id stands for.
function describe(request, things) {
  const [, group, id] = request.path.split("?")[0].split("/");
  const body = request.body && typeof request.body === "object" ? request.body : {};
  const target = id ? things[id] : null;
  const nameKey = NAME_KEYS.find((k) => body[k]);
  const place = (key) => (ORDER.indexOf(key) + 1) || ORDER.length + 1;
  const fields = Object.entries(body).filter(([key]) => key !== nameKey).sort(([a], [b]) => place(a) - place(b));
  const facts = fields.map(([key, value]) => {
    const values = (Array.isArray(value) ? value : [value]).map((v, i) => {
      if (key === "body") return brief(String(v));
      if (key.endsWith("_ids")) return nameOf(things[v]) ? `${v}  ${nameOf(things[v])}` : String(v);
      return key === "steps" ? `${i + 1}. ${v}` : String(v);
    });
    // A change to something that exists says what it was.
    const was = target && target[key] !== undefined && target[key] !== "" && String(target[key]) !== String(value) ? String(target[key]) : null;
    return { label: LABELS[key] ?? key, values, was };
  });
  return {
    title: TITLES[`${request.method} ${group}`] ?? `${request.method} ${request.path}`,
    name: nameKey ? String(body[nameKey]) : nameOf(target) ?? id ?? "",
    facts,
  };
}

const clock = (iso) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export default class PersonalOS extends View {
  init(_props, cx) {
    this.pending = [];
    this.things = {};
    // ids already shown, so only a new one makes a sound; null until the first answer.
    this.seen = null;
    this.deciding = {};
    this.loading = false;
    if (checking()) return;
    cx.timer.every(2000, (cx) => this.load(cx));
    this.load(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        const oldest = this.pending[0];
        if (oldest && (command === "approve" || command === "reject")) this.decide(cx, oldest.id, command);
      }
    });
  }

  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      let pending = [];
      try {
        pending = await get("/approvals?status=pending");
      } catch {
        // PersonalOS isn't running: nothing to approve.
      }
      const ids = pending.map((a) => a.id);
      const arrived = this.seen !== null && ids.some((id) => !this.seen.has(id));
      const changed = ids.join() !== this.pending.map((a) => a.id).join();
      this.seen = new Set(ids);
      if (changed && pending.length) {
        try {
          const lists = await Promise.all(["/values", "/beliefs", "/rules", "/decisions"].map(get));
          this.things = Object.fromEntries(lists.flat().map((thing) => [thing.id, thing]));
        } catch {
          // The requests still show, with bare ids.
        }
      }
      this.pending = pending;
      this.loading = false;
      if (arrived) playSound("blocked");
      if (changed) cx.notify();
    });
  }

  decide(cx, id, verb) {
    if (this.deciding[id]) return;
    this.deciding[id] = verb;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await fetch(`${url()}/approvals/${id}/${verb}`, { method: "POST" });
        const answer = await r.json();
        // Approved, but PersonalOS refused the change itself (a rule resting on a belief that doesn't exist).
        if (answer.status === "failed") notify({ title: "PersonalOS refused the change", body: answer.result?.error?.message ?? id, level: "error" });
        else if (!r.ok) notify({ title: `Could not ${verb} ${id}`, body: answer.error?.message ?? String(r.status), level: "error" });
      } catch {
        notify({ title: `Could not ${verb} ${id}`, body: "PersonalOS did not answer", level: "error" });
      }
      delete this.deciding[id];
      this.load(cx);
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    if (!this.pending.length) return div();

    const button = (id, label, primary, verb, request) => {
      const busy = this.deciding[request.id];
      return h_flex().id(`${id}-${request.id}`).h(28).px(12).items_center().rounded(7).text_size(12).font_medium()
        .border_1().border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.popover).text_color(primary ? t.solid_foreground : t.foreground)
        .when(Boolean(busy), (el) => el.opacity(busy === verb ? 0.7 : 0.4))
        .when(!busy, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)))
        // A press on a button decides; it doesn't start dragging the card.
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.decide(cx, request.id, verb))
        .child(label);
    };

    const fact = ({ label, values, was }) => h_flex().gap(10).items_start().text_size(12)
      .child(div().w(66).flex_none().text_color(t.dim).child(label))
      .child(v_flex().flex_1().min_w(0).gap(2).text_color(t.muted)
        .children(values.map((v) => div().child(v)))
        .when(Boolean(was), (el) => el.child(div().text_color(t.dim).child(`was ${was}`))));

    const row = (request, i) => {
      const d = describe(request, this.things);
      return v_flex().px(14).py(12).gap(9)
        .when(i > 0, (el) => el.border_t(1).border_color(t.border))
        .child(h_flex().gap(8).items_center().text_size(12)
          // Waiting on you: the one amber mark.
          .child(div().w(3).h(14).flex_none().rounded(2).bg(t.blocked))
          .child(div().flex_none().font_semibold().text_color(t.foreground).child(d.title))
          .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(request.agent))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(clock(request.created_at))))
        .when(Boolean(d.name), (el) => el.child(div().text_size(13).text_color(t.foreground).child(d.name)))
        .when(d.facts.length > 0, (el) => el.child(v_flex().gap(5).children(d.facts.map(fact))))
        .child(h_flex().pt(2).gap(8).justify_end()
          .child(button("reject", "Reject", false, "reject", request))
          .child(button("approve", "Approve", true, "approve", request)));
    };

    return v_flex().id("personalos").w(380).text_color(t.foreground)
      .child(h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(12)
        .child(div().flex_1().font_semibold().text_color(t.muted).child("PersonalOS"))
        .child(div().text_color(t.blocked).child(`${this.pending.length} waiting`)))
      .child(v_flex().id("personalos-list").max_h(600).overflow_y_scrollbar().children(this.pending.map(row)));
  }
}
