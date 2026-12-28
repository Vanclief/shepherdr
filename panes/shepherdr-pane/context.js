// How full an agent's context is, for the pane bar: how much each model reads
// well, and where each agent compacts the conversation by itself.

// Tokens a model still reads well (its sweet spot). These are estimates: no
// vendor publishes quality by context length for the current models. They come
// from the state tracking scores in LEAPS (arXiv 2610.25919, figure 11), the
// skill that drops most with length, for the closest model tested: the longest
// length where it keeps three quarters of its 8k score, and one tested length
// more because today's models are newer. GPT-5.6 Sol held to 128k, the longest
// in that figure; Claude Opus 4.8 to 64k; Gemini 3.5 Flash to 32k.
const SWEET_SPOTS = [
  [/gpt/i, 128_000],
  [/opus|sonnet|fable|haiku/i, 100_000],
  [/gemini/i, 64_000],
];
const OTHER_SWEET_SPOT = 100_000;

// Tokens where the agent compacts with its default settings. Codex isn't here:
// codex.js reads its limit from config.toml.
// grug: fixed numbers, so a window changed with /autocompact or
// AGY_CLI_AUTO_COMPACT_OVERRIDE isn't seen. Save it in statusline.sh if either
// agent starts to report it.
const COMPACTS_AT = {
  "claude-code": 367_000, // code.claude.com/docs/en/model-config, "auto"
  antigravity: 512_000, // measured by users, antigravity-cli issues 1586 and 1812
};

export const sweetSpot = (model) => SWEET_SPOTS.find(([name]) => name.test(model ?? ""))?.[1] ?? OTHER_SWEET_SPOT;

// The tokens that fit before the agent compacts, or the window if that's
// smaller or the agent's limit isn't known.
export const contextLimit = (app, { window, compactAt }) => Math.min(compactAt ?? COMPACTS_AT[app] ?? window, window);

// How urgent it is to compact, 0 to 3: within the sweet spot, past it, at one and
// a half times and at twice it. Also 3 when the agent is about to compact by
// itself, at 90% of the way. The steps are a judgment, not a benchmark.
export function contextLevel(model, tokens, limit) {
  const past = tokens / sweetSpot(model);
  if (past >= 2 || tokens >= limit * 0.9) return 3;
  if (past >= 1.5) return 2;
  return past >= 1 ? 1 : 0;
}
