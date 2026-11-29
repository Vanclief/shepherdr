// Herdr's toast, except an agent's notification leads with its conversation's
// title, then the machine and space, then "<Agent> finished"; the title in its level's color,
// like the dot; the machine in the accent color, as in the shepherdr-spaces list.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, agents, spaces, exec } from "herdr";

// Same as the tabs and agents mods: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// Herdr's agent toasts say "<Agent> finished" over "<space> / <tab>".
function agentToast(p, host) {
  const inTab = agents().filter((a) => `${a.space_name} / ${a.tab_name}` === p.body);
  if (inTab.length === 0) return p;
  const a = inTab.find((x) => x.status === "done" || x.status === "blocked") ?? inTab[0];
  const named = a.tab_name !== String(a.tab_index);
  const title = clean(a.title);
  const conversation = (title && title !== a.program?.name ? title : null) ?? a.pane_name ?? (named ? a.tab_name : null);
  if (!conversation) return p;
  const machine = spaces().find((s) => s.id === a.space)?.machine ?? host;
  return { ...p, title: conversation, body: null, machine, space: a.space_name, agent: p.title };
}

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

export default class Toast extends View {
  init(_props, cx) {
    // This computer's hostname (mini-m4-16g style) in place of "This computer".
    this.host = "This computer";
    cx.spawn(async (cx) => {
      const r = await exec("hostname", ["-s"]).catch(() => null);
      const h = r?.code === 0 ? r.stdout.trim() : "";
      if (h) { this.host = h; cx.notify(); }
    });
  }

  render(cx) {
    const t = theme();
    const raw = props() ?? {};
    const tone = t[DOT[raw.level] ?? "accent"];
    const p = raw.body ? agentToast(raw, this.host) : raw;
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(tone))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .gap(1)
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(p.machine ? 14 : 13).text_color(tone))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          // An agent's toast, most important first: conversation, machine, space, agent.
          .when(Boolean(p.machine), (el) => el.child(h_flex().gap(5).text_size(12)
            .child(div().flex_none().font_medium().text_color(t.accent).child(p.machine))
            .child(div().flex_none().text_color(t.dim).child("·"))
            .child(div().min_w(0).truncate().text_color(t.foreground).child(p.space))))
          .when(Boolean(p.agent), (el) => el.child(text(p.agent).text_size(12).text_color(t.foreground)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
