// A pi extension that keeps pi's model, thinking level and context use per Herdr
// terminal, for the shepherdr-pane bar: ~/.cache/herdr-agents/<terminal>.json.
// Put it in ~/.pi/agent/extensions/ on each computer that runs pi. Does nothing
// outside Herdr.
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export default function (pi: any) {
  const id = process.env.HC_TERMINAL_ID;
  if (!id) return;
  const dir = join(homedir(), ".cache", "herdr-agents");
  const out = join(dir, `${id}.json`);
  const save = (_event: unknown, ctx: any) => {
    const usage = ctx.getContextUsage?.();
    const effort = ctx.thinkingLevel ?? pi.getThinkingLevel?.();
    const data = {
      model: ctx.model?.name ?? ctx.model?.id ?? null,
      effort: effort && effort !== "off" ? effort : null,
      tokens: usage?.tokens ?? null,
      window: usage?.contextWindow ?? ctx.model?.contextWindow ?? null,
    };
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${out}.tmp`, JSON.stringify(data));
      renameSync(`${out}.tmp`, out);
    } catch {}
  };
  for (const event of ["session_start", "turn_end", "agent_end", "model_select", "thinking_level_select", "session_compact"]) {
    pi.on(event, save);
  }
}
