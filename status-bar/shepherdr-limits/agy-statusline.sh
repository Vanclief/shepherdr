#!/bin/sh
# Antigravity CLI (agy) status line. Saves the quota agy hands its status line
# to ~/.cache/herdr-limits/agy.json for the shepherdr-limits mod, hands the
# payload to the shepherdr-pane bar (model, effort, context per pane), then
# prints the model name as the status line.
input=$(cat)
pane_hook="$HOME/.config/herdr-app/mods/shepherdr-pane/statusline.sh"
[ -x "$pane_hook" ] && printf '%s' "$input" | /bin/sh "$pane_hook" >/dev/null 2>&1 &
# And tells Herdr how to reopen this conversation if the tab is lost. Not in
# the background: it finds agy as the process that started this script.
printf '%s' "$input" | /bin/sh "$(dirname "$0")/../../resume/report.sh" agy >/dev/null 2>&1
dir="$HOME/.cache/herdr-limits"
limits=$(printf '%s' "$input" | jq -c 'select(.quota) | {at: now, quota}' 2>/dev/null)
if [ -n "$limits" ]; then
  mkdir -p "$dir"
  printf '%s\n' "$limits" > "$dir/agy.json.$$" && mv "$dir/agy.json.$$" "$dir/agy.json"
fi
printf '%s\n' "$(printf '%s' "$input" | jq -r '.model.display_name // .model.id // empty' 2>/dev/null)"
