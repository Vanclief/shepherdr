#!/bin/sh
# Keeps what Claude Code's status line gets (model, effort, context) and
# the account it runs on, per Herdr terminal, for the shepherdr-pane bar:
# ~/.cache/herdr-claude/<terminal>.json. Call it from your status line command
# with the payload on stdin:
#   printf '%s' "$input" | sh ~/.config/herdr-app/mods/shepherdr-pane/claude-statusline.sh
# Does nothing outside Herdr.
set -eu
input=$(cat)
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
dir="$HOME/.cache/herdr-claude"
mkdir -p "$dir"
out="$dir/$HC_TERMINAL_ID.json"
printf '%s' "$input" | jq -c --arg account "${CLAUDE_CONFIG_DIR:-}" '{
  model: .model.display_name,
  effort: .effort.level,
  tokens: ((.context_window.current_usage // {}) | (.input_tokens // 0) + (.cache_creation_input_tokens // 0) + (.cache_read_input_tokens // 0)),
  window: .context_window.context_window_size,
  account: $account
}' >"$out.tmp"
mv "$out.tmp" "$out"
