#!/bin/sh
# Links every mod in this repo (<area>/<mod>/mod.json) into Herdr's mods
# folder and sets up hot reload through watchman. Safe to run again.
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
