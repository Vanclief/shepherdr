// Compacts an agent's conversation some minutes after it finishes an answer, when
// its context is past the model's sweet spot. It types /compact as a person would,
// and presses Enter only if that is all the input holds, so a draft stays.

const COMMAND = "/compact";
const RECHECK_MS = 30_000;

// What the input starts with. Claude Code and Antigravity draw it between two rules.
// The menu they open under it as a command is typed starts the same way.
const PROMPTS = { "claude-code": "❯", antigravity: ">", codex: "›" };
export const compacts = (app) => app in PROMPTS;

// The text in the agent's input, or null when the screen doesn't show one (a dialog).
// An empty input can hold a hint, which reads like a draft.
export function inputText(app, screen) {
  const lines = screen.split("\n").map((l) => l.replace(/[\u2800-\u28ff]/g, " ").trim()); // Codex animates dots there
  const rule = (l) => l?.startsWith("───");
  const at = lines.findLastIndex((l, i) => l.startsWith(PROMPTS[app]) && (app === "codex" || (rule(lines[i - 1]) && lines.slice(i).some(rule))));
  if (at < 0) return null;
  const rest = lines.slice(at);
  const end = rest.findIndex((l) => (app === "codex" ? l === "" : rule(l)));
  return rest.slice(0, end < 0 ? undefined : end).join("\n").slice(PROMPTS[app].length).trim();
}

export class AutoCompact {
  constructor(app, terminal, { hc, sleep }) {
    this.app = app;
    this.terminal = terminal;
    this.hc = hc;
    this.sleep = sleep;
    this.finished = null; // when the agent stopped working, null while it works
    this.done = undefined; // the answer already dealt with, by when it finished
    this.answer = null; // the one waiting: { since, at, seen, draft }
  }

  // Call it often. `since` is when the agent finished its answer, null while it
  // works; `minutes` is how long to wait, 0 for never; `due` is whether its context
  // is past the sweet spot.
  async tick({ since, minutes, due }, now = Date.now()) {
    if (this.busy) return;
    // The context shrank, so its own compaction is over, even with a queued
    // message already running.
    if (!due) this.sent = false;
    if (since == null) { this.finished = null; this.done ??= null; return; }
    // Codex reports a new time at the first key typed after an answer. Keep the first.
    since = this.finished ??= since;
    // Leaves alone what finished before this started, or while it was off, and
    // the end of its own compaction.
    if (this.done === undefined || !minutes || this.sent) {
      if (this.sent && since === this.done) return;
      this.done = since;
      this.sent = false;
      this.answer = null;
      return;
    }
    if (since === this.done) return;
    if (this.answer?.since !== since) this.answer = { since, at: now, checkAt: 0, seen: null, draft: null };
    // The first look at the input is early, so the second is on time.
    const left = this.answer.at + minutes * 60_000 - now;
    if (!due || left > RECHECK_MS || now < this.answer.checkAt) return;
    this.busy = true;
    try { await this.compact(this.answer, now, left <= 0); } finally { this.busy = false; }
  }

  async input() {
    const { code, stdout } = await this.hc(["read", "--lines", "0", this.terminal]);
    return code === 0 ? inputText(this.app, stdout) : null;
  }

  async compact(answer, now, ready) {
    answer.checkAt = now + RECHECK_MS;
    const text = await this.input();
    // Text that changed since the last look is someone typing. Text that stays is a
    // hint or a left draft: typing tells which, and a draft is then left alone.
    const still = text === "" || text === answer.seen;
    answer.seen = text;
    if (!ready || text == null || !still || (text && text === answer.draft)) return;

    await this.hc(["keys", this.terminal, ...COMMAND]);
    let typed;
    for (let i = 0; i < 5 && !typed?.includes(COMMAND); i++) {
      await this.sleep(300);
      typed = await this.input();
    }
    if (typed === COMMAND) {
      this.done = answer.since;
      this.sent = true;
      await this.hc(["keys", this.terminal, "enter"]);
    } else {
      answer.draft = text;
      await this.hc(["keys", this.terminal, ...Array(COMMAND.length).fill("backspace")]);
    }
  }
}
