// The open pull requests of the repo the focused pane is in, from `gh pr list`
// run in that folder (on the machine the space is on). The current branch's PR
// gets its own card at the top, with the PR's commits. Click a PR to open it in
// the browser; the number and the button next to the branch copy them. The list
// is kept in shared() per folder, so reopening the panel or restarting Herdr
// shows it at once and pulls again only once it is two minutes old.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, theme, checking, props, shared, setShared } from "herdr";

const FIELDS = "number,title,author,headRefName,isDraft,reviewDecision,statusCheckRollup,url,updatedAt,labels,additions,deletions";
const CACHE = "shepherdr-prs.cache", FRESH = 120000, KEEP = 20;

// What a row needs, without the checks' full rollup, so the cache stays small.
const slim = (p) => ({
  number: p.number, title: p.title, author: p.author?.login ?? "", headRefName: p.headRefName, isDraft: p.isDraft,
  reviewDecision: p.reviewDecision, checks: checks(p.statusCheckRollup), url: p.url, updatedAt: p.updatedAt,
  labels: (p.labels ?? []).map((l) => ({ name: l.name, color: l.color })), additions: p.additions, deletions: p.deletions,
});

// Saves one folder's list, keeping the KEEP most recently pulled folders.
function remember(key, entry) {
  const all = { ...(shared(CACHE) ?? {}), [key]: entry };
  const keys = Object.keys(all).sort((a, b) => all[b].at - all[a].at).slice(0, KEEP);
  setShared(CACHE, Object.fromEntries(keys.map((k) => [k, all[k]])));
}

// The folder Herdr's Changes panel follows: the focused pane's, else the space's.
function location() {
  // props().folder: a fixed folder, for screenshots.
  if (props()?.folder) return { cwd: props().folder, on: null };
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
    this.commits = []; // the current branch's PR's commits, as { oid, headline }
    this.note = null;
    this.loading = false;
    this.at = 0; // when the shown list was pulled
    this.copied = null; // what was just copied, as "branch-<n>" or "number-<n>"
    if (checking()) return;
    cx.timer.every(FRESH, (cx) => this.load(cx, true));
  }

  // Also called while drawing, so it changes state but never asks to redraw itself.
  // A new folder shows its cached list and pulls only when that is stale; `force` always pulls.
  load(cx, force = false) {
    const { cwd, on } = location(), key = JSON.stringify({ cwd, on });
    if (key !== this.key) {
      const c = shared(CACHE)?.[key];
      this.key = key; this.prs = c?.prs ?? []; this.branch = c?.branch ?? null; this.commits = c?.commits ?? []; this.at = c?.at ?? 0;
      this.note = c && !c.prs.length ? "No open pull requests" : null;
    }
    if (!cwd) { this.note = "No folder"; return; }
    if (!force && Date.now() - this.at < FRESH) return;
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
          this.prs = []; this.branch = null; this.commits = [];
        } else {
          this.branch = branch.code === 0 ? branch.stdout.trim() : null;
          const prs = JSON.parse(list.stdout).map(slim);
          this.prs = [...prs.filter((p) => p.headRefName === this.branch), ...prs.filter((p) => p.headRefName !== this.branch)];
          this.note = prs.length ? null : "No open pull requests";
          const mine = this.prs.find((p) => p.headRefName === this.branch);
          const view = mine && await exec("gh", ["pr", "view", String(mine.number), "--json", "commits"], { cwd, on, timeout: 20000 });
          if (key !== this.key) return;
          this.commits = view?.code === 0
            ? JSON.parse(view.stdout).commits.map((c) => ({ oid: c.oid.slice(0, 7), headline: c.messageHeadline }))
            : [];
          this.at = Date.now();
          remember(key, { prs: this.prs, branch: this.branch, commits: this.commits, at: this.at });
        }
      } catch (e) {
        this.note = /ENOENT|not found/i.test(String(e)) ? "Install gh to see pull requests" : String(e.message ?? e);
      } finally {
        this.loading = false;
        // The folder changed while pulling: pull the new one now rather than at the next tick.
        if (key !== this.key) this.load(cx);
        cx.notify();
      }
    });
  }

  render(cx) {
    const { cwd, on } = location();
    if (JSON.stringify({ cwd, on }) !== this.key && !checking()) this.load(cx);
    const t = theme();
    const folder = cwd ? cwd.replace(/\/+$/, "").split("/").pop() : null;
    const CHECK = { failing: [t.blocked, "Checks failing"], running: [t.working, "Checks running"], passing: [t.done, "Checks passing"] };
    const REVIEW = { APPROVED: ["Approved", t.done], CHANGES_REQUESTED: ["Changes requested", t.blocked], REVIEW_REQUIRED: ["Review required", t.muted] };

    // A small rounded tag: a tinted fill and a dot in its color, the text kept readable.
    const pill = (text, color) => h_flex().flex_none().h(18).px(6).gap(4).items_center().rounded(9).bg(`${color}24`)
      .child(div().size(6).flex_none().rounded(3).bg(color))
      .child(div().text_size(10.5).text_color(t.foreground).child(text));

    // A click that copies `text` without opening the PR, then shows a check for a moment.
    const copyOnClick = (el, id, text) => el.cursor_pointer().on_click((_e, cx) => {
      cx.stop_propagation();
      cx.write_to_clipboard(text);
      this.copied = id;
      cx.notify();
      cx.timer.after(1500, (cx) => { if (this.copied === id) { this.copied = null; cx.notify(); } });
    });
    const CHECK_ICON = "mods/workspace-chrome/check.svg";

    const copyBranch = (p) => {
      const id = `branch-${p.number}`, done = this.copied === id;
      return copyOnClick(div().id(`pr-copy-${p.number}`).size(20).flex_none().flex().items_center().justify_center().rounded(5)
        .text_color(done ? t.done : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(done ? "Copied" : "Copy branch name"), id, p.headRefName)
        .child(svg(done ? CHECK_ICON : "mods/shepherdr-prs/copy.svg").size(12));
    };

    const copyNumber = (p) => {
      const id = `number-${p.number}`, done = this.copied === id;
      return copyOnClick(h_flex().id(`pr-number-${p.number}`).flex_none().h(20).px(5).gap(3).items_center().rounded(5)
        .text_size(11).text_color(done ? t.done : t.ansi3).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(done ? "Copied" : "Copy PR number"), id, String(p.number))
        .when(done, (el) => el.child(svg(CHECK_ICON).size(11)))
        .child(`#${p.number}`);
    };

    // The branch in two colors: its prefix ("fix/", "noria/") and its name.
    const branchName = (name) => {
      const cut = name.lastIndexOf("/") + 1;
      return h_flex().min_w(0)
        .when(cut > 0, (el) => el.child(div().flex_none().text_color(t.ansi5).child(name.slice(0, cut))))
        .child(div().min_w(0).truncate().text_color(t.ansi6).child(name.slice(cut)));
    };

    const row = (p) => {
      const [dot, checkText] = CHECK[p.checks] ?? [t.border, "No checks"];
      const review = p.isDraft ? ["Draft", t.dim] : REVIEW[p.reviewDecision];
      const tags = [...(review ? [pill(review[0], review[1])] : []), ...(p.labels ?? []).map((l) => pill(l.name, `#${l.color}`))];
      return v_flex().id(`pr-${p.number}`).flex_none().px(10).py(8).gap(5).rounded(8).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => exec("open", [p.url]))
        // Title line: checks dot, title, number.
        .child(h_flex().gap(8).items_center()
          .child(div().id(`pr-checks-${p.number}`).size(8).flex_none().rounded(4).bg(dot).tooltip(checkText))
          .child(div().id(`pr-title-${p.number}`).flex_1().min_w(0).truncate().text_size(13).font_medium()
            .text_color(p.isDraft ? t.muted : t.foreground).tooltip(p.title).child(p.title))
          .child(copyNumber(p)))
        // Branch line, with its copy button.
        .child(h_flex().pl(16).gap(5).items_center().text_size(11.5)
          .child(svg("mods/workspace-chrome/git-branch.svg").size(12).flex_none().text_color(t.ansi6))
          .child(branchName(p.headRefName))
          .child(copyBranch(p)))
        // Who, when, how big.
        .child(h_flex().pl(16).gap(6).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_none().text_color(t.muted).child(p.author))
          .child(div().flex_none().child("·"))
          .child(div().flex_none().child(ago(p.updatedAt)))
          .when(p.additions != null, (el) => el
            .child(div().flex_none().child("·"))
            .child(div().flex_none().text_color(t.done).child(`+${p.additions}`))
            .child(div().flex_none().text_color(t.blocked).child(`−${p.deletions}`))))
        // Review state and labels.
        .when(tags.length > 0, (el) => el.child(h_flex().pl(16).gap(4).flex_wrap().children(tags)));
    };

    // A small uppercase heading over a group.
    const heading = (text, color = t.dim) => div().px(10).pt(6).pb(2).text_size(10).font_semibold().text_color(color).child(text.toUpperCase());

    // The current branch: its name, then its PR and that PR's commits, or a note that it has none.
    const mine = this.prs.find((p) => p.headRefName === this.branch);
    const others = this.prs.filter((p) => p !== mine);
    const n = this.commits.length;
    const commit = (c) => h_flex().px(10).h(20).gap(8).items_center().text_size(11.5)
      .child(div().flex_none().size(6).rounded(3).border_1().border_color(t.ansi6))
      .child(div().flex_none().text_size(10.5).text_color(t.ansi3).child(c.oid))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.headline));
    const current = this.branch && v_flex().id("prs-current").flex_none().py(6).gap(2).rounded(10)
      .border_1().border_color(t.accent).bg(t.selected)
      .child(h_flex().px(10).pt(2).gap(6).items_center()
        .child(div().flex_none().text_size(10).font_semibold().text_color(t.accent).child("YOU ARE ON"))
        .child(svg("mods/workspace-chrome/git-branch.svg").size(13).flex_none().text_color(t.ansi6))
        .child(div().min_w(0).text_size(13).font_semibold().child(branchName(this.branch))))
      .child(mine
        ? v_flex().gap(2).child(row(mine)).when(n > 0, (el) => el
          .child(h_flex().px(10).gap(6).items_center()
            .child(div().text_size(10).font_semibold().text_color(t.dim).child(`${n} COMMIT${n === 1 ? "" : "S"}`))
            .child(div().flex_1().h(1).bg(t.border)))
          .child(v_flex().pb(2).children(this.commits.map(commit))))
        : div().px(10).py(4).text_size(11.5).text_color(t.dim).child(this.loading && !this.at ? "Looking for its pull request…" : "No pull request for this branch yet"));

    return v_flex().id("prs").size_full().when(Boolean(props()?.folder), (el) => el.w(400).h(760)).min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("Pull requests"))
        .when(this.prs.length > 0, (el) => el.child(div().h(18).px(6).flex().items_center().rounded(9).bg(t.raised)
          .text_size(10.5).font_medium().text_color(t.muted).child(String(this.prs.length))))
        .child(div().flex_1())
        .when(Boolean(folder), (el) => el.child(h_flex().min_w(0).gap(4).items_center().text_size(11).text_color(t.dim)
          .child(svg("mods/workspace-chrome/folder.svg").size(12).flex_none())
          .child(div().min_w(0).truncate().child(folder))))
        .child(div().id("prs-refresh").size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(this.loading ? t.working : t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh")
          .on_click((_e, cx) => { this.load(cx, true); cx.notify(); })
          .child(this.loading
            ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900)
            : svg("mods/shepherdr-prs/refresh.svg").size(13))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("prs-list").absolute().inset_0().overflow_y_scroll().p(6).gap(4)
          .when(Boolean(current), (el) => el.child(current).when(others.length > 0, (el) => el.child(heading("Other pull requests"))))
          .children(others.map(row))
          .when(this.prs.length === 0 && !current, (el) => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.note ?? (this.loading ? "Loading pull requests…" : "")))))
        .child(Scrollbar.vertical("prs-list").absolute().inset_0()));
  }
}
