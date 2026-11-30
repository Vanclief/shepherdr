// One PersonalOS note, to read: the text of a Markdown note, drawn. Opened as a
// window by shepherdr-personalos-panel with props { id, url }, so it can stay
// open beside the agents. Drag it by its title bar; × closes it.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, TextView } from "gpui-base";
import { theme, props, checking, closeOverlay, exec } from "herdr";

export default class PersonalOSNote extends View {
  init(_props, cx) {
    this.note = null;
    this.error = null;
    if (checking()) return;
    const { id, url } = props() ?? {};
    cx.spawn(async (cx) => {
      try {
        const r = await fetch(`${url}/notes/${id}`);
        const answer = await r.json();
        if (r.ok) this.note = answer;
        else this.error = answer.error?.message ?? `${id}: ${r.status}`;
      } catch {
        this.error = `No answer from ${url}`;
      }
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const n = this.note;
    // A press on a control or on the text is not a drag of the window.
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id) => h_flex().id(id).h(24).px(7).flex_none().items_center().rounded(6).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop);

    return v_flex().id("personalos-note").size_full().bg(t.background).text_color(t.foreground)
      .child(h_flex().h(40).flex_none().pl(14).pr(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(svg("mods/shepherdr-personalos-note/note.svg").size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(n?.title ?? props()?.id ?? "Note"))
        .when(Boolean(n?.file), (el) => el.child(button("note-file").text_size(11).tooltip("Show the file")
          .on_click(() => exec("open", ["-R", n.file])).child(n.file.split("/").pop())))
        .child(button("note-close").text_size(15).on_click(() => closeOverlay(props().overlay)).child("×")))
      .child(div().id("note-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(26).py(18).on_mouse_down("left", stop)
        .when(Boolean(n), (el) => el.child(TextView.markdown("note-text", n.body ?? "").selectable(true)))
        .when(!n, (el) => el.child(div().text_size(12).text_color(t.dim).child(this.error ?? "Asking PersonalOS…"))));
  }
}
