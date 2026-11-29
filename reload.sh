#!/bin/sh
# Herdr's file watcher doesn't follow the symlinks install.sh makes, so a save
# here wouldn't hot-reload. Watchman (set up by install.sh) runs this with the
# changed files; touching the link (a mod's folder, or a config file) makes
# Herdr reload it.
app="$HOME/.config/herdr-app"
for f in "$@"; do
  case "$f" in
    config/*) link="$app/${f#config/}" ;;
    *) link="$app/mods/$(printf '%s\n' "$f" | cut -d/ -f2)" ;;
  esac
  [ -L "$link" ] && touch -h "$link"
done
exit 0
