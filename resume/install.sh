#!/bin/sh
# Makes report.sh a SessionStart hook of Claude Code and Codex on this machine,
# for every account of each. (Antigravity needs no hook: its status line,
# shepherdr-limits/agy-statusline.sh, calls report.sh.) install.sh runs this.
# Safe to run again: it replaces its own hook, so the path follows this folder.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
command -v jq >/dev/null 2>&1 || { echo "resume: install jq and run again" >&2; exit 0; }

# hook <file> <agent>: `sh report.sh <agent>` as a SessionStart hook in <file>,
# in place of an older one of ours. Written in place, so a file that is a link
# to another account's stays one.
hook() {
  [ -f "$1" ] || echo '{}' >"$1"
  jq --arg command "sh '$here/report.sh' $2" '
    .hooks.SessionStart = ((.hooks.SessionStart // []) | map(select(any(.hooks[]?; .command | test("resume/report\\.sh")) | not)))
      + [{hooks: [{type: "command", command: $command}]}]' "$1" >"$1.tmp" || { rm -f "$1.tmp"; echo "resume: left $1 as it is" >&2; return 1; }
  if cmp -s "$1" "$1.tmp"; then rm "$1.tmp"; return 1; fi
  cat "$1.tmp" >"$1" && rm "$1.tmp"
}

for dir in "$HOME"/.claude "$HOME"/.claude-*; do
  # An account's folder, not another tool's ~/.claude-something.
  if [ ! -d "$dir" ] || { [ "$dir" != "$HOME/.claude" ] && [ ! -f "$dir/.claude.json" ]; }; then continue; fi
  if hook "$dir/settings.json" claude; then echo "Claude Code: hooked ${dir#"$HOME"/} (conversations started from now on come back after a reboot)"; fi
done
for dir in "$HOME"/.codex "$HOME"/.codex-*; do
  [ -d "$dir" ] || continue
  if hook "$dir/hooks.json" codex; then echo "Codex: hooked ${dir#"$HOME"/}. Codex skips a new hook until you trust it: type /hooks in Codex once. It reports only when started as: codex --no-daemon"; fi
done
