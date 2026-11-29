# shepherdr

My mods for the [Herdr](https://herdr.dev) desktop app, grouped by where they live in the window.

| Area | Mod | What it does |
| --- | --- | --- |
| `status-bar/` | `limits` | Plan limits for Codex, Antigravity (Gemini pools) and Claude Code, with bars that turn yellow, orange and red, and the time until each window resets. With several accounts, click the provider name to pick one from a menu. |
| `status-bar/` | `status` | The machine the shown space is on with its CPU, RAM and GPU use (macOS or Linux, nothing to install there), the branch, and how many agents need you |
| `sidebar/` | `my-agents` | The Agents panel, in grouped or priority views |
| `panels/` | `prs` | The open pull requests of the repo the focused pane is in, with checks, review state and your branch's first; click one to open it. Add `{ "id": "prs", "type": "block", "content": { "mod": "prs" } }` to the layout's `panel-body` stack; the PRs button in `my-tabs` or `ctrl-s g` shows or hides it. Needs `gh` |
| `panels/` | `usage` | Every Claude, Antigravity and Codex account: its plan limits (each window, how full, when it resets, as the `limits` bar last read them) and the tokens it used today, in 7 or 30 days or all time, with the last 14 days as bars. Tokens come from this computer's logs (`usage.py`, needs `python3`; the first run takes about half a minute). Claude replies count for the account whose prompt history holds their session; headless `claude -p` runs leave none and count for main. Add it to `panel-body` like `prs` |
| `tab-bar/` | `my-tabs` | Herdr's tab bar with PRs and Usage buttons next to Files and Changes. Point the layout's `tabs` block at it |
| `overlays/` | `my-toast` | Notifications that lead with the agent's conversation title, then the machine and space, then the agent. Set `"toast": "my-toast"` at the layout's root |
| `overlays/` | `claude-account` | Switches the focused Claude Code to another account and back into the same conversation (`ctrl-s a`, or "Switch Claude account" in the palette) |
| `keys/` | `prefix` | tmux-style prefix: `ctrl-s`, then a key |
| `panes/` | `auto-width` | Keeps each terminal about 1000px wide and widens the tab before `cmd-d` splits it |

## Install

```sh
./install.sh
```

This links each `<area>/<mod>` into `~/.config/herdr-app/mods/<mod>`, and `config/` (below) into `~/.config/herdr-app`. Herdr's
watcher doesn't follow those links, so the script also sets a watchman trigger
that runs `reload.sh` on save, which touches the link so Herdr hot-reloads the mod.
Without watchman, run `touch -h ~/.config/herdr-app/mods/<mod>` after editing.

My Herdr config lives in `config/`: `keys.json`, `settings.json`, my layout
(`layouts/my-layout.json`, which places these mods) and theme. `install.sh`
links each into `~/.config/herdr-app/` (keeping any file Herdr made there as
`<file>.orig`), so Herdr's own changes (zoom, settings screen) land here too.
Its state files (`shared.json`, `view.json`, `layouts/.state/`) stay out.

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

## claude-account

Each Claude account is a config folder: `~/.claude` plus `~/.claude-<name>`.
Add one with `CLAUDE_CONFIG_DIR=~/.claude-<name> claude auth login`, then run
`overlays/claude-account/share.sh ~/.claude-<name>`. It links the conversations,
instructions, settings, skills and the rest from `~/.claude`, so the other
account can resume the same conversation, and leaves alone whatever the account
already has. Folder trust stays per account: the first time an account opens a
folder, Claude Code asks to trust it.
