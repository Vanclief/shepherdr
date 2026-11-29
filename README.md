# shepherdr

My mods for the [Herdr](https://herdr.dev) desktop app, grouped by where they live in the window.

| Area | Mod | What it does |
| --- | --- | --- |
| `status-bar/` | `limits` | Plan limits for Codex, Antigravity (Gemini pools) and Claude Code, with bars that turn yellow, orange and red, and the time until each window resets. With several accounts, click the provider name to pick one from a menu. |
| `status-bar/` | `system` | CPU, RAM and GPU use of the machine the shown space is on (macOS or Linux, nothing to install there), in the same bars |
| `status-bar/` | `status` | Herdr's status bar (machine, branch, agents) without the commands hint |
| `sidebar/` | `my-agents` | The Agents panel, in grouped or priority views |
| `overlays/` | `my-toast` | Notifications, naming an agent's unnamed tab by its title (as the tab bar does) instead of its number. Set `"toast": "my-toast"` at the layout's root |
| `keys/` | `prefix` | tmux-style prefix: `ctrl-s`, then a key |
| `panes/` | `auto-width` | Keeps each terminal about 1000px wide and widens the tab before `cmd-d` splits it |

## Install

```sh
./install.sh
```

This links each `<area>/<mod>` into `~/.config/herdr-app/mods/<mod>`. Herdr's
watcher doesn't follow those links, so the script also sets a watchman trigger
that runs `reload.sh` on save, which touches the link so Herdr hot-reloads the mod.
Without watchman, run `touch -h ~/.config/herdr-app/mods/<mod>` after editing.

Placing mods in the window (layouts) and binding keys (`keys.json`) stay in
`~/.config/herdr-app`, outside this repo.

## limits

- **Claude:** `claude-usage.sh [config-dir]` asks Claude Code for its usage
  (the `/usage` data, Fable included). No prompt is sent and no tokens are spent.
  Accounts: `~/.claude` plus every `~/.claude-<name>` with a login.
- **Codex:** the latest `rate_limits` event in the session logs of `~/.codex`
  and every `~/.codex-<name>` (`CODEX_HOME`).
- **Antigravity:** needs `agy-statusline.sh` as agy's status line, in
  `~/.gemini/antigravity-cli/settings.json`:

  ```json
  "statusLine": { "type": "command", "command": "/Users/<you>/.config/herdr-app/mods/limits/agy-statusline.sh" }
  ```
