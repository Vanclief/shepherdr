# shepherdr

Mods for the [Herdr](https://herdr.dev) desktop app, for running many coding
agents (Claude Code, Codex, Antigravity) at once: see their plan limits, how
much each account is really used, the PRs of the repo you're in, and
notifications that say which conversation finished.

![Herdr with the Usage panel, the PRs and Usage buttons, and plan limits in the status bar](docs/screenshot.jpg)

## What's inside

| Mod | Where | What it does |
| --- | --- | --- |
| [`usage`](#usage) | side panel | Subscriptions: every Claude, Antigravity and Codex account with each limit window (how full, how fast it's going, when it resets or runs out) and its share of the provider's use, with the last 14 days as bars. Tells you which account has room, which will run out early and which ones you really use. |
| [`prs`](#prs) | side panel | The open pull requests of the repo the focused pane is in: checks, review state, your branch's PR first. Click one to open it. |
| [`my-tabs`](#my-tabs) | tab bar | Herdr's tab bar with **PRs** and **Usage** buttons next to Files and Changes. |
| [`limits`](#limits) | status bar | Plan limits for Claude Code, Antigravity and Codex: bars that turn yellow, orange and red, and the time until each window resets. With several accounts, click the provider to pick which one it shows. |
| `status` | status bar | The machine the shown space is on, with its CPU, RAM and GPU use (macOS or Linux, nothing to install there), the branch, and how many agents need you. |
| [`my-toast`](#my-toast) | notifications | Notifications that lead with the conversation's title, then the machine and space, then the agent. |
| `my-agents` | sidebar | Herdr's Agents panel, in grouped or priority views. |
| `my-spaces` | sidebar | Herdr's Spaces list with the machine names in blue. |
| [`claude-account`](#claude-account) | popup | Moves the focused Claude Code conversation to another account (when one runs out), back into the same conversation. |
| [`my-pane`](#my-pane) | panes | Herdr's pane bar with the Claude Code conversation's model, effort, context left and account. Can sit at the bottom of the pane. |
| `auto-width` | panes | Keeps each terminal about 1000px wide and widens the tab before a split. |
| [`prefix`](#optional-tmux--vim-keys) | keys | Optional: tmux-style `ctrl-s` prefix with vim-style moves. |

## Install

Needs Herdr, and for some mods: [`gh`](https://cli.github.com) (logged in)
for `prs`, `python3` for `usage`, `jq` for Antigravity limits.
[`watchman`](https://facebook.github.io/watchman/) is optional and gives
hot reload while you edit the mods.

```sh
git clone https://github.com/Vanclief/shepherdr ~/shepherdr
cd ~/shepherdr && ./install.sh
```

`install.sh` links each mod into `~/.config/herdr-app/mods/` and changes
nothing else. Then place the mods in your layout (below). An agent can do the
whole thing: point it at this README.

### Place the mods in your layout

Herdr's shipped layouts are read-only, so work on a copy:

```sh
herdr-app do layout.clone '{"name":"main","as":"my-layout"}'
```

Then edit `~/.config/herdr-app/layouts/my-layout.json`. Herdr applies each save
live; if it rejects one, it says why in `my-layout.error`. Take what you want:

- **Tab bar with PRs and Usage buttons:** set the `tabs` block's content to
  `{ "mod": "my-tabs" }`.
- **PRs and Usage panels:** add two children to the `panel-body` stack, next to
  `files` and `changes`:
  ```json
  { "id": "prs", "type": "block", "content": { "mod": "prs" } },
  { "id": "usage", "type": "block", "content": { "mod": "usage" } }
  ```
- **Status bar with limits:** replace the `status` block (the one with
  `workspace-status`) with this row:
  ```json
  { "id": "status-row", "type": "row", "size": { "px": 28 }, "resizable": false, "children": [
    { "id": "status", "type": "block", "size": { "weight": 2 }, "content": { "mod": "status" } },
    { "id": "limits", "type": "block", "size": { "weight": 3 }, "content": { "mod": "limits" } },
    { "id": "auto-width", "type": "block", "size": { "px": 1 }, "content": { "mod": "auto-width" } }
  ] }
  ```
  `auto-width` draws nothing; it only needs to be somewhere in the layout. Leave
  it out if you don't want it.
- **Pane bar with Claude's model, effort, context and account:** in the
  `main` block's `pane.header`, set `content` to `{ "mod": "my-pane" }`, and
  `"position": "bottom"` to put it under the pane. It needs one line in your
  Claude Code status line ([below](#my-pane)).
- **Notifications:** add `"toast": "my-toast"` at the layout's root.
- **Agents panel:** set the `agents` block's content to `{ "mod": "my-agents" }`.
- **Spaces list:** set the `spaces` block's content to `{ "mod": "my-spaces" }`.

Usage reads the limits the status bar publishes, so add `limits` too if you
add `usage`.

### Optional: tmux / vim keys

For tmux and vim hands. Add to the `"global"` section of
`~/.config/herdr-app/keys.json`:

```json
"ctrl-s": "mod.open:prefix",
"cmd-d": "auto-width.split-right"
```

`ctrl-s` opens a bar of one-key actions, like a tmux prefix:

![The ctrl-s prefix bar](docs/prefix.png)

`h` `j` `k` `l` move between panes and spaces, `n` / `p` change tabs, `%` and `"`
split like tmux, `z` zooms, `a` switches the Claude account, `g` shows the
PRs panel. `cmd-d` splits right through `auto-width`, so the new pane doesn't
squeeze the first one. Neither is needed for the mods to work.

## The mods

### usage

The Subscriptions panel: one card per account, grouped by provider
(screenshot at the top). Each limit window, read by the `limits` status bar,
shows how full it is and a tick where an even pace would be by now: a bar
past its tick is going too fast. When a window of a day or more would run out
before it resets at the pace so far, it says **out in** and when, in orange
(red within a day), instead of the time to the reset. It waits until 15% of
the window has gone by, and five-hour windows only get the tick: before that
the pace is noise.

The % at the top right is the account's share of that provider's use in the
period you pick (Today, 7 days, 30 days, All time), and the bars are its last
14 days. Both count input (with cache writes) and output tokens, not cache
reads: those are most of the tokens and only grow with how long a
conversation gets. The account the status bar shows is marked **in bar**.

Tokens come from the logs on this computer, read by `usage.py`: Claude Code's
`~/.claude*/projects`, Codex's `~/.codex*/sessions`, Antigravity's
`~/.gemini/antigravity-cli/brain`. The first run takes about half a minute;
after that it only reads files that changed. Claude accounts usually share
one conversations folder, so a reply counts for the account whose prompt
history holds its conversation; headless `claude -p` runs leave none and count
for the default account. Use on other computers counts in an account's limits
but not in its share.

### prs

<img src="docs/prs.png" alt="Pull requests panel" width="400">

Runs `gh pr list` in the focused pane's folder (on the machine its space is
on), every minute and when you change folder. The dot is the checks: red
failing, blue running, green passing, gray none. The PR for your current branch
comes first. Open it with the **PRs** button or `ctrl-s g`.

### my-tabs

<img src="docs/tab-bar.png" alt="PRs and Usage buttons in the tab bar" width="280">

A copy of Herdr's tab bar (`tabs` 0.1.18) with the two buttons added. Like
Files and Changes, the side panel you open is remembered per space. Being a
copy, it doesn't get Herdr's later changes to the tab bar.

### limits

With several Claude accounts, the bar follows the focused pane: focus a Claude
Code pane and it shows that pane's account (this needs the status line line
from [`my-pane`](#my-pane)). A pick from the menu holds until you focus another
Claude pane.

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

### my-pane

The pane bar, with Claude Code's model, effort (green for low up to red for
max), context left and account on the right. The % is the window left, as
Claude Code shows it. Its color is how well the model still reads that much:
models read long contexts worse well before their window is full (see RULER,
NoLiMa and Chroma's "Context Rot"), so it turns yellow at 100k tokens, orange
at 150k and red at 200k, whatever the window. A small window also turns at
half, three quarters and 90% used. Claude Code
only tells its status line command these, so that command has to pass them on.
In the script your `statusLine` runs, add:

```sh
printf '%s' "$input" | sh ~/.config/herdr-app/mods/my-pane/claude-statusline.sh
```

where `$input` is the JSON Claude Code gave the script on stdin. It writes
`~/.cache/herdr-claude/<terminal>.json` and does nothing outside Herdr. A pane
shows its line after Claude Code's next reply there. Panes on other machines
show the bar without it.

### my-toast

<img src="docs/toast.png" alt="A notification" width="320">

Herdr's agent notifications say "Claude finished" over "space / tab". This one
leads with the conversation's title (in the color of its dot), then the machine (blue) and space, then
the agent. Other notifications look as before.

### claude-account

Each Claude account is a config folder: `~/.claude` plus `~/.claude-<name>`.
Add one with `CLAUDE_CONFIG_DIR=~/.claude-<name> claude auth login`, then run
`overlays/claude-account/share.sh ~/.claude-<name>`. It links the conversations,
instructions, settings, skills and the rest from `~/.claude`, so the other
account can resume the same conversation, and leaves alone whatever the account
already has. Folder trust stays per account: the first time an account opens a
folder, Claude Code asks to trust it.

Open it with `ctrl-s a` or "Switch Claude account" in the palette, and pick an
account: it ends Claude Code in that pane and starts it again on the new
account, in the same conversation. A new conversation with nothing sent yet
isn't saved, so the new account starts a new one. The status bar follows.

### Account names and colors

Give accounts a name and a color in `~/.config/herdr-app/accounts.json`. The
account switcher, the limits bar and its account menu, the Usage panel and the
pane bar use them:

```json
{
  "claude": {
    "main": { "name": "Personal", "color": "blue" },
    "work": { "name": "Work", "color": "purple" }
  }
}
```

Accounts go by their folder's name: `main` for `~/.claude`, `work` for
`~/.claude-work`; `codex` works the same way, and Antigravity's one account is
`"agy": { "main": … }`. A color is `red`, `green`,
`yellow`, `blue`, `purple` or `cyan` from your theme, or `#rrggbb`. Without the
file, accounts keep their folder names. Changes show within a minute (five for
the Usage panel, or press its ↻).

## Editing

Edit a mod here and save: watchman (set up by `install.sh`) runs `reload.sh`,
which touches the mod's link so Herdr reloads it. Without watchman, run
`touch -h ~/.config/herdr-app/mods/<mod>`. Check a mod with
`herdr-app check ~/.config/herdr-app/mods/<mod>`.

`config/` is my own Herdr setup (keys, settings, layout, theme).
`./install.sh --config` links it into `~/.config/herdr-app` (keeping any
file there as `<file>.orig`); you probably want your own instead.
