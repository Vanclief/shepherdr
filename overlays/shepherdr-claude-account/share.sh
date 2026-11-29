#!/bin/sh
# Usage: share.sh ~/.claude-<name>
# Links what a conversation needs to carry on the same way on another account
# (conversations and memory, instructions, settings, skills, agents, keys,
# hooks, plugins, status line) from ~/.claude into that account's folder.
# Anything the account already has stays as it is.
set -eu
dir=${1:?usage: share.sh ~/.claude-<name>}
[ -d "$dir" ] || { echo "no folder $dir: log in first (CLAUDE_CONFIG_DIR=$dir claude auth login)"; exit 1; }
for f in projects CLAUDE.md settings.json skills agents keybindings.json hooks plugins statusline.sh; do
  [ -e "$HOME/.claude/$f" ] || continue
  if [ -e "$dir/$f" ] || [ -L "$dir/$f" ]; then echo "kept   $f (the account has its own)"; continue; fi
  ln -s "$HOME/.claude/$f" "$dir/$f" && echo "linked $f"
done
