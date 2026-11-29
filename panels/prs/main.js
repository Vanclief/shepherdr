// The open pull requests of the repo the focused pane is in, from `gh pr list`
// run in that folder (on the machine the space is on). The current branch's PR
// comes first. Click one to open it in the browser.
import { View, div } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, theme, shared, setShared, checking } from "herdr";

const FIELDS = "number,title,author,headRefName,isDraft,reviewDecision,statusCheckRollup,url,updatedAt";

// The folder Herdr's Changes panel follows: the focused pane's, else the space's.
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

const ago = (iso) => {
  const d = (Date.now() - Date.parse(iso)) / 1000;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : `${Math.round(d / 86400)}d`;
};

// One state for all of a PR's checks: failing beats running beats passing.
function checks(rollup) {
  if (!rollup?.length) return null;
  const states = rollup.map((c) => c.conclusion || c.state || c.status);
  if (states.some((s) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(s))) return "failing";
  if (states.some((s) => !s || ["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"].includes(s))) return "running";
  return "passing";
}

export default class Prs extends View {
  init(_props, cx) {
    this.key = null;
    this.prs = [];
    this.branch = null;
    this.note = null;
    this.loading = false;
    if (checking()) return;
    // The tab bar closes the side panel on a space switch unless its child is listed here.
    const panels = shared("workspace.panels") ?? [];
    if (Array.isArray(panels) && !panels.includes("prs")) setShared("workspace.panels", [...panels, "prs"]);
    cx.timer.every(60000, (cx) => this.load(cx));
  }

  // Also called while drawing, so it changes state but never asks to redraw itself.
  load(cx) {
    const { cwd, on } = location(), key = JSON.stringify({ cwd, on });
    if (key !== this.key) { this.key = key; this.prs = []; this.branch = null; this.note = null; }
    if (!cwd) { this.note = "No folder"; return; }
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const [list, branch] = await Promise.all([
          exec("gh", ["pr", "list", "--limit", "50", "--json", FIELDS], { cwd, on, timeout: 20000 }),
          exec("git", ["branch", "--show-current"], { cwd, on }),
        ]);
        if (key !== this.key) return;
        if (list.code !== 0) {
          const err = list.stderr.trim();
          this.note = /not a git repository|no git remotes/i.test(err) ? "Not a GitHub repo" : err.split("\n")[0] || "gh failed";
          this.prs = [];
        } else {
          this.branch = branch.code === 0 ? branch.stdout.trim() : null;
          const prs = JSON.parse(list.stdout);
          this.prs = [...prs.filter((p) => p.headRefName === this.branch), ...prs.filter((p) => p.headRefName !== this.branch)];
          this.note = prs.length ? null : "No open pull requests";
        }
      } catch (e) {
        this.note = /ENOENT|not found/i.test(String(e)) ? "Install gh to see pull requests" : String(e.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    const { cwd, on } = location();
    if (JSON.stringify({ cwd, on }) !== this.key && !checking()) this.load(cx);
    const t = theme();
    const folder = cwd ? cwd.replace(/\/+$/, "").split("/").pop() : null;
    const CHECK = { failing: t.blocked, running: t.working, passing: t.done };
    const REVIEW = { APPROVED: ["Approved", t.done], CHANGES_REQUESTED: ["Changes requested", t.blocked] };

    const row = (p) => {
      const mine = p.headRefName === this.branch;
      const state = checks(p.statusCheckRollup);
      const review = p.isDraft ? ["Draft", t.dim] : REVIEW[p.reviewDecision];
      return v_flex().id(`pr-${p.number}`).flex_none().px(10).py(7).gap(3).rounded(8).cursor_pointer()
        .when(mine, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click(() => exec("open", [p.url]))
        .child(h_flex().gap(7).items_center()
          .child(div().size(7).flex_none().rounded(4).bg(state ? CHECK[state] : t.border))
          .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(p.isDraft ? t.muted : t.foreground).child(p.title))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`#${p.number}`)))
        .child(h_flex().pl(14).gap(6).items_center().text_size(11.5).text_color(t.muted)
          .child(div().min_w(0).truncate().text_color(mine ? t.accent : t.muted).child(p.headRefName))
          .child(div().flex_none().text_color(t.dim).child("·"))
          .child(div().flex_none().child(p.author?.login ?? ""))
          .child(div().flex_none().text_color(t.dim).child(ago(p.updatedAt)))
          .when(Boolean(review), (el) => el.child(div().flex_none().text_color(review[1]).child(review[0]))));
    };

    return v_flex().id("prs").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("Pull requests"))
        .when(this.prs.length > 0, (el) => el.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(String(this.prs.length))))
        .child(div().flex_1())
        .when(Boolean(folder), (el) => el.child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(folder)))
        .child(div().id("prs-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_size(13).text_color(this.loading ? t.working : t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.load(cx); cx.notify(); }).child("↻")))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("prs-list").absolute().inset_0().overflow_y_scroll().p(6).gap(2).children(this.prs.map(row))
          .when(this.prs.length === 0, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.note ?? (this.loading ? "Loading pull requests…" : "")))))
        .child(Scrollbar.vertical("prs-list").absolute().inset_0()));
  }
}
