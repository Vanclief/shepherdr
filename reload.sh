#!/bin/sh
# Herdr's file watcher doesn't follow the mods/<name> symlinks, so a save here
# wouldn't hot-reload. Watchman (set up by install.sh) runs this with the
# changed files; touching a mod's link makes Herdr reload that mod.
mods="$HOME/.config/herdr-app/mods"
for f in "$@"; do
  name=$(printf '%s\n' "$f" | cut -d/ -f2)
  [ -L "$mods/$name" ] && touch -h "$mods/$name"
done
exit 0
