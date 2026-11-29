#!/bin/sh
# Keeps what Claude Code's status line gets (model, effort, context left) and
# the account it runs on, per Herdr terminal, for the my-pane bar:
# ~/.cache/herdr-claude/<terminal>.json. Call it from your status line command
# with the payload on stdin:
#   printf '%s' "$input" | sh ~/.config/herdr-app/mods/my-pane/claude-statusline.sh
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
  context: .context_window.remaining_percentage,
  account: $account
}' >"$out.tmp"
mv "$out.tmp" "$out"
