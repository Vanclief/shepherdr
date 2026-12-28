#!/bin/sh
# Prints Claude Code's own usage answer (the data /usage shows, including
# per-model weekly buckets such as Fable) as one JSON line.
# Uses Claude Code's get_usage control request: no prompt is sent, no tokens
# are spent, no session is saved, and user hooks and MCP servers are not loaded.
# Usage: claude-usage.sh [config-dir]  (a config dir reads that account,
# the way CLAUDE_CONFIG_DIR does; none reads the default ~/.claude account)
if [ -n "${1:-}" ]; then export CLAUDE_CONFIG_DIR="$1"; else unset CLAUDE_CONFIG_DIR; fi
# Herdr has the login shell's PATH, without what only an interactive shell adds
# (nvm in .zshrc, where an npm-installed claude lives): ask that shell for its own.
if ! command -v claude >/dev/null; then
  PATH=$("${SHELL:-/bin/zsh}" -lic env </dev/null 2>/dev/null | sed -n 's/^PATH=//p' | tail -1):$PATH
  export PATH
  command -v claude >/dev/null || { echo "claude is not on the PATH" >&2; exit 127; }
fi
dir=$(mktemp -d) || exit 1
pid=
trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null; rm -rf "$dir"' EXIT
mkfifo "$dir/in" || exit 1
cd "$dir" || exit 1

claude -p --setting-sources local --strict-mcp-config --no-session-persistence \
  --input-format stream-json --output-format stream-json --verbose \
  < "$dir/in" > "$dir/out" 2>/dev/null &
pid=$!

exec 3>"$dir/in"
printf '%s\n' '{"type":"control_request","request_id":"usage","request":{"subtype":"get_usage","skip_behaviors":true}}' >&3

i=0
while [ "$i" -lt 150 ]; do
  line=$(grep -m1 '"request_id":"usage"' "$dir/out" 2>/dev/null)
  if [ -n "$line" ]; then
    printf '%s\n' "$line"
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || exit 1
  sleep 0.2
  i=$((i + 1))
done
exit 1
