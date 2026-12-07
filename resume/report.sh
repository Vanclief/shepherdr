#!/bin/sh
# Tells Herdr how to reopen this agent's conversation, so a tab that is lost
# (a reboot, a crash) comes back in its conversation instead of an empty shell.
# Herdr runs again what the tab's program last reported (the Program Resume
# Protocol, OSC 7577: https://www.superlogical.com/rex/docs/build/program-resume).
# Claude Code, Antigravity and Codex don't report, so a hook of each calls this
# with the hook's JSON on stdin:
#   sh report.sh claude|agy|codex
# Does nothing outside Herdr, before the conversation has an id, or for an
# agent that another agent started. Codex must run with --no-daemon: otherwise
# its shared background server runs the hook, and that is not in any tab.
set -eu
agent=$1
case $agent in
  claude) process=claude ;;
  agy) process=antigravity ;;
  codex) process=codex ;;
  *) echo "report.sh: unknown agent: $agent" >&2; exit 2 ;;
esac
input=$(cat)
[ -n "${HC_TERMINAL_ID:-}" ] && [ -n "${OSC7577_TOKEN:-}" ] || exit 0

id=$(printf '%s' "$input" | jq -r '.session_id // .conversation_id // empty')
[ -n "$id" ] || exit 0

# The agent this hook belongs to is its nearest ancestor by that name. It must
# be what the terminal shows (alone in the foreground): a `claude -p` that
# another agent runs is not the conversation the tab should come back to.
pid=$PPID
while [ "$(basename "$(ps -o comm= -p "$pid")")" != "$process" ]; do
  pid=$(ps -o ppid= -p "$pid" | tr -d ' ')
  [ "${pid:-1}" -gt 1 ] || exit 0
done
[ "$(ps -o pgid=,tpgid= -p "$pid" | awk '{ print $1 "," $2 }')" = "$pid,$pid" ] || exit 0

# Herdr has the agent's command line word by word, a moment after it starts.
tries=0
until terminal=$(hc get "$HC_TERMINAL_ID" --json) && [ "$(printf '%s' "$terminal" | jq -r '.foreground.pid')" = "$pid" ]; do
  tries=$((tries + 1))
  [ "$tries" -lt 10 ] || { echo "report.sh: Herdr doesn't show $agent ($pid) in the foreground of $HC_TERMINAL_ID" >&2; exit 1; }
  sleep 0.2
done

# The command that reopens it, each word in base64. Claude Code keeps the
# account it runs on and its flags, without the ones that pick a conversation
# and without the prompt it started with (a bare word). A flag takes the next
# word unless it is one of $no_value.
# grug: Antigravity and Codex come back without their flags (model, mode),
# but for Codex's --no-daemon, which this needs to report again.
# Keeping them needs the same table for each; add it when one is missed.
argv=$(printf '%s' "$terminal" | jq -r --arg agent "$agent" --arg id "$id" --arg account "${CLAUDE_CONFIG_DIR:-}" '
  ["--continue", "-c", "--fork-session", "--resume", "-r", "--session-id"] as $drop
  | ($drop + ["--verbose", "--debug", "-d", "--ide", "--chrome", "--no-chrome", "--dangerously-skip-permissions",
      "--allow-dangerously-skip-permissions", "--strict-mcp-config", "--mcp-debug"]) as $no_value
  | def kept:
      if length == 0 then []
      elif (.[0] | startswith("-") | not) then .[1:] | kept
      else (.[0] | split("=")[0]) as $name
        | (if (.[0] | contains("=")) or ($no_value | index($name)) or length < 2 or (.[1] | startswith("-")) then 1 else 2 end) as $words
        | (if $drop | index($name) then [] else .[:$words] end) + (.[$words:] | kept)
      end;
  if $agent == "claude" then
    (if $account == "" then [] else ["env", "CLAUDE_CONFIG_DIR=" + $account] end)
    + ["claude"] + (.foreground.argv[1:] | kept) + ["--resume", $id]
  elif $agent == "agy" then ["agy", "--conversation", $id]
  else ["codex"] + (.foreground.argv | map(select(. == "--no-daemon"))) + ["resume", $id]
  end | map(@base64) | join(",")')

# Signed with the terminal's token, and written to the agent's terminal: a hook
# has none of its own.
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; }
body="pid=$pid:time=$(date +%s):argv=$argv"
mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" | sha256 | cut -c1-64)
printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac" >"/dev/$(ps -o tty= -p "$pid" | tr -d ' ')"
