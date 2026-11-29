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

# With --config, my own Herdr config too (config/<path> ->
# ~/.config/herdr-app/<path>). A file Herdr made before is kept as <path>.orig.
app="$HOME/.config/herdr-app"
if [ "${1:-}" = "--config" ]; then for src in "$repo"/config/*.json "$repo"/config/*/*.json; do
  [ -f "$src" ] || continue
  rel=${src#"$repo"/config/}
  link="$app/$rel"
  mkdir -p "$(dirname "$link")"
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
