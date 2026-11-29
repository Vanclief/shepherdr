#!/bin/sh
# Antigravity CLI (agy) status line. Saves the quota agy hands its status line
# to ~/.cache/herdr-limits/agy.json for the shepherdr-limits mod, then prints
# the model name as the status line.
input=$(cat)
dir="$HOME/.cache/herdr-limits"
limits=$(printf '%s' "$input" | jq -c 'select(.quota) | {at: now, quota}' 2>/dev/null)
if [ -n "$limits" ]; then
  mkdir -p "$dir"
  printf '%s\n' "$limits" > "$dir/agy.json.$$" && mv "$dir/agy.json.$$" "$dir/agy.json"
fi
printf '%s\n' "$(printf '%s' "$input" | jq -r '.model.display_name // .model.id // empty' 2>/dev/null)"
