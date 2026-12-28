// node --test tests/compact.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { AutoCompact, inputText } from "../panes/shepherdr-pane/compact.js";

const RULE = "─".repeat(40);
const claude = (text) => `⏺ ok\n\n${RULE}\n❯ ${text}\n${RULE}\n  ⏵⏵ auto mode on`;
const MIN = 60_000;

// A Claude Code whose input takes the keys; `hint` shows while it's empty.
function agent({ draft = "", hint = "" } = {}) {
  const a = { draft, sent: [], keys: 0 };
  a.hc = async ([command, ...args]) => {
    if (command === "read") return { code: 0, stdout: claude(a.draft || hint) };
    a.keys++;
    for (const k of args.slice(1)) {
      if (k === "enter") { a.sent.push(a.draft); a.draft = ""; }
      else if (k === "backspace") a.draft = a.draft.slice(0, -1);
      else a.draft += k;
    }
    return { code: 0, stdout: "" };
  };
  a.auto = new AutoCompact("claude-code", "t1", { hc: a.hc, sleep: async () => {} });
  a.tick = (since, at, more) => a.auto.tick({ since, minutes: 5, due: true, ...more }, at);
  return a;
}

test("the input is read from each agent's screen", () => {
  assert.equal(inputText("claude-code", claude("")), "");
  assert.equal(inputText("claude-code", claude("two\n  lines")), "two\nlines");
  assert.equal(inputText("claude-code", `❯ an old message\n⏺ ok`), null);
  assert.equal(inputText("antigravity", `> old\n  ok\n${RULE}\n>\n${RULE}\nGemini Neon (High)`), "");
  const menu = "\n❯ /compact      Free up context\n  /autocompact   Set how full";
  assert.equal(inputText("claude-code", `${RULE}\n❯ /compact\n${RULE}${menu}`), "/compact");
  assert.equal(inputText("codex", "› old\n\n• ok\n\n›⠁/compact ⠈\n\n  GPT-6.3 Astra high · ~/Desktop"), "/compact");
});

test("compacts once, the set minutes after an answer", async () => {
  const a = agent();
  await a.tick(1, 0); // there when it started
  await a.tick(1, 60 * MIN);
  await a.tick(null, 61 * MIN);
  await a.tick(2, 62 * MIN);
  await a.tick(2, 66.5 * MIN); // looks at the input, half a minute early
  assert.deepEqual(a.sent, []);
  await a.tick(2, 67 * MIN);
  assert.deepEqual(a.sent, ["/compact"]);
  await a.tick(2, 67.1 * MIN); // before the agent starts on it
  await a.tick(null, 67.2 * MIN);
  await a.tick(3, 68 * MIN); // the compaction's own end
  await a.tick(3, 90 * MIN);
  assert.equal(a.sent.length, 1);
  await a.tick(null, 90.5 * MIN);
  await a.tick(4, 91 * MIN);
  await a.tick(4, 95.5 * MIN);
  await a.tick(4, 96 * MIN);
  assert.equal(a.sent.length, 2);
});

test("counts the answer an agent was on when it started", async () => {
  const a = agent();
  await a.tick(null, 0);
  await a.tick(1, MIN);
  await a.tick(1, 6 * MIN);
  assert.deepEqual(a.sent, ["/compact"]);
});

test("not within the sweet spot, nor for what finished while it was off", async () => {
  const a = agent();
  await a.tick(null, 0);
  await a.tick(2, MIN);
  await a.tick(2, 20 * MIN, { due: false });
  await a.tick(2, 21 * MIN, { minutes: 0 });
  await a.tick(2, 40 * MIN);
  assert.equal(a.keys, 0);
});

test("a draft stays, and is tried only once", async () => {
  const a = agent({ draft: "half a thought" });
  await a.tick(null, 0);
  await a.tick(2, MIN);
  for (let at = 6; at < 30; at += 0.5) await a.tick(2, at * MIN);
  assert.equal(a.draft, "half a thought");
  assert.deepEqual(a.sent, []);
  assert.equal(a.keys, 2); // typed, and taken back
  a.draft = "";
  await a.tick(2, 31 * MIN);
  assert.deepEqual(a.sent, ["/compact"]);
});

test("leaves the input alone while someone types", async () => {
  const a = agent();
  await a.tick(null, 0);
  await a.tick(2, MIN);
  for (let at = 6; at < 12; at += 0.5) { a.draft += "x"; await a.tick(2, at * MIN); }
  assert.equal(a.keys, 0);
});

test("a hint in an empty input doesn't stop it", async () => {
  const a = agent({ hint: "Try \"fix the tests\"" });
  await a.tick(null, 0);
  await a.tick(2, MIN);
  await a.tick(2, 5.5 * MIN);
  await a.tick(2, 6 * MIN);
  assert.deepEqual(a.sent, ["/compact"]);
});

test("typing after an answer doesn't start the wait again", async () => {
  const a = agent({ hint: "Ask Codex to do anything" });
  await a.tick(null, 0);
  for (let at = 1; at < 6; at += 0.25) await a.tick(at < 3 ? 1 : 2, at * MIN); // a key at 3
  assert.deepEqual(a.sent, []);
  await a.tick(2, 6 * MIN);
  assert.deepEqual(a.sent, ["/compact"]);
});

test("counts the answer to a message queued during its compaction", async () => {
  const a = agent();
  await a.tick(null, 0);
  await a.tick(1, MIN);
  await a.tick(1, 6 * MIN);
  await a.tick(null, 6.1 * MIN);
  await a.tick(null, 7 * MIN, { due: false }); // compacted, on the queued message
  await a.tick(null, 9 * MIN);
  await a.tick(2, 10 * MIN);
  await a.tick(2, 15 * MIN);
  assert.equal(a.sent.length, 2);
});

test("doesn't compact again when compacting wasn't enough", async () => {
  const a = agent();
  await a.tick(null, 0);
  await a.tick(1, MIN);
  await a.tick(1, 6 * MIN);
  await a.tick(null, 6.1 * MIN);
  for (let at = 7; at < 30; at++) await a.tick(2, at * MIN);
  assert.equal(a.sent.length, 1);
});
