#!/bin/sh
# Keeps what Claude Code's or Antigravity's status line gets (model, effort,
# context) and the Claude account it runs on, per Herdr terminal, for the
# shepherdr-pane bar: ~/.cache/herdr-agents/<terminal>.json. Call it from your
# status line command with the payload on stdin:
#   printf '%s' "$input" | sh ~/.config/herdr-app/mods/shepherdr-pane/statusline.sh
# Does nothing outside Herdr.
set -eu
input=$(cat)
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
dir="$HOME/.cache/herdr-agents"
mkdir -p "$dir"
out="$dir/$HC_TERMINAL_ID.json"
printf '%s' "$input" | jq -c --arg account "${CLAUDE_CONFIG_DIR:-}" '
  if .product == "antigravity" then {
    model: (.model.display_name // "" | sub(" \\([^)]*\\)$"; "")),
    effort: .model.effort,
    tokens: .context_window.total_input_tokens,
    window: .context_window.context_window_size
  } else {
    model: .model.display_name,
    effort: .effort.level,
    tokens: ((.context_window.current_usage // {}) | (.input_tokens // 0) + (.cache_creation_input_tokens // 0) + (.cache_read_input_tokens // 0)),
    window: .context_window.context_window_size,
    account: $account
  } end' >"$out.tmp"
mv "$out.tmp" "$out"
