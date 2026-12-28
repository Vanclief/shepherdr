// node --test tests/context.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { contextLevel, contextLimit, sweetSpot } from "../panes/shepherdr-pane/context.js";

test("the limit is where the agent compacts, never past the window", () => {
  assert.equal(contextLimit("claude-code", { window: 1_000_000 }), 217_000);
  assert.equal(contextLimit("claude-code", { window: 200_000 }), 200_000);
  assert.equal(contextLimit("antigravity", { window: 1_048_576 }), 150_000);
  assert.equal(contextLimit("codex", { window: 258_400, compactAt: 233_000 }), 233_000);
  assert.equal(contextLimit("codex", { window: 258_400, compactAt: null }), 258_400);
  assert.equal(contextLimit("pi", { window: 128_000 }), 128_000);
});

test("the sweet spot goes by the model's name", () => {
  assert.equal(sweetSpot("GPT-6.3-Astra"), 128_000);
  assert.equal(sweetSpot("Opus 5.6"), 100_000);
  assert.equal(sweetSpot("Gemini Neon"), 64_000);
  assert.equal(sweetSpot(undefined), 100_000);
});

test("the level goes by how far past the sweet spot, or by a near compaction", () => {
  const levels = (model, limit, tokens) => tokens.map((n) => contextLevel(model, n, limit));
  assert.deepEqual(levels("GPT-6.3-Astra", 233_000, [127_999, 128_000, 192_000, 209_700, 300_000]), [0, 1, 2, 3, 3]);
  assert.deepEqual(levels("Opus 5.6", 217_000, [99_999, 100_000, 150_000, 195_000, 195_300]), [0, 1, 2, 2, 3]);
  assert.deepEqual(levels("Gemini Neon", 150_000, [63_999, 64_000, 96_000, 128_000]), [0, 1, 2, 3]);
  // A window smaller than the sweet spot still turns before it's full.
  assert.deepEqual(levels("small", 32_000, [28_799, 28_800]), [0, 3]);
});
