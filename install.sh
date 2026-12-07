#!/bin/sh
# Links every mod in this repo (<area>/<mod>/mod.json) into Herdr's mods
# folder and sets up hot reload through watchman. With --config it also links
# config/ (my own keys, settings and layout) into Herdr's config folder.
# Safe to run again.
set -eu
repo=$(cd "$(dirname "$0")" && pwd)
mods="$HOME/.config/herdr-app/mods"
mkdir -p "$mods"

for json in "$repo"/*/*/mod.json; do
  dir=$(dirname "$json")
  name=$(basename "$dir")
  link="$mods/$name"
  if [ -L "$link" ]; then
    ln -sfn "$dir" "$link"
  elif [ -e "$link" ]; then
    echo "skip $name: $link is a real folder; move it away and run again" >&2
    continue
  else
    ln -s "$dir" "$link"
  fi
  echo "linked $name -> ${dir#"$repo"/}"
done

# The Spotify panel talks to Spotify through a small Go helper, and agents
# reach the mods' tools through shepherdr-mcp; both are Go.
if command -v go >/dev/null 2>&1; then
  if (cd "$repo/panels/shepherdr-spotify" && go build -o shepherdr-spotify .); then echo "built shepherdr-spotify helper"
  else echo "shepherdr-spotify: go build failed" >&2; fi
  if (cd "$repo/mcp" && go build -o shepherdr-mcp .); then echo "built shepherdr-mcp: $repo/mcp/shepherdr-mcp"
  else echo "shepherdr-mcp: go build failed" >&2; fi
else
  echo "Go not found; install it and run again for the Spotify panel and shepherdr-mcp" >&2
fi

# The shepherdr-pane bar learns each agent's model, effort and context from it
# (Codex needs nothing). pi: an extension. Antigravity: a status line command,
# unless it has one. Claude Code: a line in your own status line script.
pane="$repo/panes/shepherdr-pane"
if [ -d "$HOME/.pi/agent" ] || command -v pi >/dev/null 2>&1; then
  mkdir -p "$HOME/.pi/agent/extensions"
  ln -sfn "$pane/pi-herdr.ts" "$HOME/.pi/agent/extensions/pi-herdr.ts"
  echo "pi: linked the pane bar extension (restart pi to load it)"
fi
agy="$HOME/.gemini/antigravity-cli/settings.json"
if [ -f "$agy" ]; then
  if ! command -v jq >/dev/null 2>&1; then echo "Antigravity: install jq and run again" >&2
  elif [ "$(jq -r '.statusLine.command // empty' "$agy")" = "" ]; then
    jq --arg c "$mods/shepherdr-limits/agy-statusline.sh" '.statusLine = {type: "command", command: $c}' "$agy" >"$agy.tmp" && mv "$agy.tmp" "$agy"
    echo "Antigravity: status line set to shepherdr-limits/agy-statusline.sh"
  elif ! jq -r '.statusLine.command' "$agy" | grep -q -e agy-statusline.sh -e shepherdr-pane/statusline.sh; then
    echo "Antigravity: it has its own status line; pipe its input to $mods/shepherdr-pane/statusline.sh there" >&2
  fi
fi
if [ -f "$HOME/.claude/settings.json" ] && ! grep -rqs "shepherdr-pane/statusline.sh" "$HOME/.claude/settings.json" "$HOME/.claude/statusline.sh"; then
  echo "Claude Code: in your status line script, add: printf '%s' \"\$input\" | sh $mods/shepherdr-pane/statusline.sh" >&2
fi

# Each agent tells Herdr how to reopen its conversation, so a tab lost in a
# reboot comes back in it: resume/report.sh, as a hook of Claude Code and Codex
# (Antigravity's status line above calls it).
sh "$repo/resume/install.sh"

# With --config, my own Herdr config too (config/<path> ->
# ~/.config/herdr-app/<path>). A file Herdr made before is kept as <path>.orig.
app="$HOME/.config/herdr-app"
if [ "${1:-}" = "--config" ]; then for src in "$repo"/config/*.json "$repo"/config/*/*.json; do
  [ -f "$src" ] || continue
  rel=${src#"$repo"/config/}
  link="$app/$rel"
  mkdir -p "$(dirname "$link")"
  # Account names are personal: a real accounts.json there stays as it is.
  if [ "$rel" = accounts.json ] && [ -e "$link" ] && [ ! -L "$link" ]; then echo "kept your accounts.json"; continue; fi
  if [ -e "$link" ] && [ ! -L "$link" ]; then mv "$link" "$link.orig"; fi
  ln -sfn "$src" "$link"
  echo "linked $rel -> config/$rel"
done; fi

if command -v watchman >/dev/null 2>&1; then
  watchman watch "$repo" >/dev/null
  watchman -j >/dev/null <<JSON
["trigger", "$repo", {
  "name": "herdr-reload",
  "expression": ["allof", ["type", "f"], ["not", ["dirname", ".git"]]],
  "command": ["$repo/reload.sh"],
  "append_files": true
}]
JSON
  echo "hot reload: watchman trigger set"
else
  echo "hot reload: watchman not found; after editing, run: touch -h $mods/<mod>" >&2
fi
