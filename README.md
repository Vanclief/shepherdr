# shepherdr

Mods for the [Herdr](https://herdr.dev) desktop app, for running many coding
agents at once.

![Herdr with shepherdr: the agents in the sidebar, a Claude Code pane with its model, effort and context in the pane bar, the Usage panel on the right, the machine and plan limits in the status bar](docs/screenshot.jpg)

## The mods

| Mod | Where | What it does |
| --- | --- | --- |
| [`shepherdr-usage`](#shepherdr-usage) | side panel | Every Claude, Antigravity and Codex account with each limit window (how full, how fast it's going, when it resets or runs out). Tells you which account has room and which will run out early. |
| [`shepherdr-prs`](#shepherdr-prs) | side panel | The open pull requests of the repo the focused pane is in: checks, review state, labels, size, your branch's PR first. Click one to open it, or copy its number or branch name. |
| [`shepherdr-spotify`](#shepherdr-spotify) | side panel | Build playlists as moods: pick one, find songs like it, add or remove each with one click. A compact player on top (play/pause/skip, volume, where it plays). Agents can play, search and make playlists through [`shepherdr-mcp`](#shepherdr-mcp). |
| [`shepherdr-browsers`](#shepherdr-browsers) | side panel | The [browser-harness](https://github.com/browser-use/browser-harness) daemons running on this computer: which have a browser, the page each is on, and which are up with no browser left. Stop any of them with one click. |
| [`shepherdr-tabs`](#shepherdr-tabs) | tab bar | Herdr's tab bar with a **Panels** menu (PRs, Usage, Spotify, Browsers) next to Files and Changes. |
| [`shepherdr-limits`](#shepherdr-limits) | status bar | Plan limits for Claude Code, Antigravity and Codex: bars that turn yellow, orange and red, and the time until each window resets. Shows the focused agent's; click for every provider and account. Has the [auto-compact](#auto-compact) switch. |
| [`shepherdr-status`](#shepherdr-status) | status bar | The machine the shown space is on, with its CPU, RAM, GPU and disk use (macOS or Linux, nothing to install there), a cup that keeps it awake, the branch, and how many agents need you. |
| [`shepherdr-toast`](#shepherdr-toast) | notifications | Notifications that lead with the conversation's title, then the machine and space, then the agent. |
| `shepherdr-agents` | sidebar | Herdr's Agents panel, in grouped or priority views. |
| `shepherdr-chrome` | sidebar | Herdr's sidebar header, saying Shepherdr. |
| `shepherdr-spaces` | sidebar | Herdr's Spaces list with the machine names in blue. |
| [`shepherdr-claude-account`](#shepherdr-claude-account) | popup | Moves the focused Claude Code conversation to another account (when one runs out), back into the same conversation. |
| [`shepherdr-pane`](#shepherdr-pane) | panes | Herdr's pane bar with the agent's model, effort and context left (Claude Code, Antigravity, pi and Codex), and the Claude account. Can sit at the bottom of the pane. |
| `shepherdr-auto-width` | panes | Keeps each terminal about 1000px wide and widens the tab before a split. |
| [`shepherdr-prefix`](#optional-tmux--vim-keys) | keys | Optional: tmux-style `ctrl-s` prefix with vim-style moves. |

## Install

Needs Herdr, and for some mods: [`gh`](https://cli.github.com) (logged in)
for `shepherdr-prs`, `jq` for Antigravity limits, [Go](https://go.dev) and
Spotify Premium for `shepherdr-spotify`, browser-harness for `shepherdr-browsers`.
[`watchman`](https://facebook.github.io/watchman/) is optional and gives
hot reload while you edit the mods.

```sh
git clone https://github.com/Vanclief/shepherdr ~/shepherdr
cd ~/shepherdr && ./install.sh
```

`install.sh` links each mod into `~/.config/herdr-app/mods/`, builds the Go
helpers, and hooks the pane bar into pi and Antigravity if they're installed
(below); for Claude Code it prints the line to add. Then place the mods in your layout (below). An agent can do the
whole thing: point it at this README.

### Place the mods in your layout

Herdr's shipped layouts are read-only, so work on a copy:

```sh
herdr-app do layout.clone '{"name":"main","as":"shepherdr"}'
```

Then edit `~/.config/herdr-app/layouts/shepherdr.json`. Herdr applies each save
live; if it rejects one, it says why in `shepherdr.error`. Take what you want:

- **Tab bar with the Panels menu:** set the `tabs` block's content to
  `{ "mod": "shepherdr-tabs" }`.
- **PRs, Usage, Spotify and Browsers panels:** add these children to the `panel-body`
  stack, next to `files` and `changes`:
  ```json
  { "id": "prs", "type": "block", "content": { "mod": "shepherdr-prs" } },
  { "id": "usage", "type": "block", "content": { "mod": "shepherdr-usage" } },
  { "id": "spotify", "type": "block", "content": { "mod": "shepherdr-spotify" } },
  { "id": "browsers", "type": "block", "content": { "mod": "shepherdr-browsers" } }
  ```
- **Status bar with limits:** replace the `status` block (the one with
  `workspace-status`) with this row:
  ```json
  { "id": "status-row", "type": "row", "size": { "px": 28 }, "resizable": false, "children": [
    { "id": "status", "type": "block", "size": { "weight": 2 }, "content": { "mod": "shepherdr-status" } },
    { "id": "limits", "type": "block", "size": { "weight": 3 }, "content": { "mod": "shepherdr-limits" } },
    { "id": "auto-width", "type": "block", "size": { "px": 1 }, "content": { "mod": "shepherdr-auto-width" } }
  ] }
  ```
  `shepherdr-auto-width` draws nothing; it only needs to be somewhere in the layout. Leave
  it out if you don't want it.
- **Pane bar with the agent's model, effort and context:** in the
  `main` block's `pane.header`, set `content` to `{ "mod": "shepherdr-pane" }`, and
  `"position": "bottom"` to put it under the pane. Claude Code and Antigravity need one
  line in their status line, and pi an extension ([below](#shepherdr-pane)).
- **Notifications:** add `"toast": "shepherdr-toast"` at the layout's root.
- **Agents panel:** set the `agents` block's content to `{ "mod": "shepherdr-agents" }`.
- **Spaces list:** set the `spaces` block's content to `{ "mod": "shepherdr-spaces" }`.
- **Sidebar header:** set the `brand` block's content to `{ "mod": "shepherdr-chrome" }`.

Usage reads the limits the status bar publishes, so add `shepherdr-limits` too if you
add `shepherdr-usage`.

### Optional: tmux / vim keys

For tmux and vim hands. Add to the `"global"` section of
`~/.config/herdr-app/keys.json`:

```json
"ctrl-s": "mod.open:shepherdr-prefix",
"cmd-d": "shepherdr-auto-width.split-right"
```

`ctrl-s` opens a bar of one-key actions, like a tmux prefix. `h` `j` `k` `l` move between panes and spaces, `n` / `p` change tabs, `%` and `"`
split like tmux, `z` zooms, `a` switches the Claude account, `g` shows the
PRs panel. `cmd-d` splits right through `shepherdr-auto-width`, so the new pane doesn't
squeeze the first one. Neither is needed for the mods to work.

## Mod by mod

### shepherdr-usage

The Usage panel: one card per account, grouped by provider. Each limit window, read by the `shepherdr-limits` status bar,
shows how full it is, the time until it resets (hover for the day and
hour), and a tick where an even pace would be by now: a bar past its tick is
going too fast. When a window of a day or more would run out before it resets
at the pace so far, a line under it says **out in** and when, in orange (red
within a day). It waits until 15% of
the window has gone by, and five-hour windows only get the tick: before that
the pace is noise.

The account the status bar shows has a border in its own color.

### shepherdr-prs

Runs `gh pr list` in the focused pane's folder (on the machine its space is
on), every two minutes. Each folder's list is kept (in `shared.json`), so
switching folders, reopening the panel or restarting Herdr shows it at once and
pulls again only once it is two minutes old; ↻ pulls now. The dot is the checks: red
failing, blue running, green passing, gray none. Click the `#number` to copy it. Under the title: the branch, its prefix and
name in two colors, with a button that copies it; the author, age and lines added and removed;
then the review state and the PR's labels in their GitHub colors. The PR for
your current branch comes first. Open the panel from the **Panels** menu or with `ctrl-s g`.

### shepherdr-spotify

Open it from the **Panels** menu. The first time, it walks you through
connecting your account: create an app in
[Spotify's developer dashboard](https://developer.spotify.com/dashboard) (Spotify
asks for Premium), set its redirect URI to `http://127.0.0.1:8888/callback`,
paste its Client ID in the panel and log in. The login is kept in
`~/.config/shepherdr-spotify/`.

On top is the **mood**: one of your playlists, with its songs and length.
Click its name to pick another or make a new one; the list keeps your Spotify
folders, read from the Spotify app on this Mac (the Web API doesn't show
them). Under it, three ways to play
it: **Random** (its songs, shuffled), **Discover** (only songs that aren't in
it but fit it) and **Loop** (its songs in order). Each repeats.

Then the player: the song, play, pause and skip, the volume, and a big **Add
me** (or **Remove me** when the song is already in the mood). The chip in the
header says where it plays; click it to move playback to another device (your
phone, a speaker, **This Mac**, which starts the Spotify app in the
background). With nothing playing, play starts on this Mac.

**Suggestions** shows three songs that fit the mood and aren't in it yet
(**New** for others), and **More by** lists an artist's songs: the one playing
and the mood's most frequent. Spotify no longer offers recommendations, so
Claude picks them (the `claude` command, if it's installed): it reads the mood
and finds artists who aren't in it yet. Without it, suggestions and Discover
come from the mood's own artists.

Below, **Find songs** searches, and the list shows the mood's songs (or the
results). Every song has one button that says what it does: **Add**, or
**Remove** when it's in the mood. A removed song stays in the list, dimmed, so
you can add it back. Click a song to play it; in the mood's list it plays the
mood from there.

The mood you picked is remembered. The cover of what's playing is kept in
`~/.config/herdr-app/data/shepherdr-spotify/` (only the latest one), because
the panel can only draw images under `~/.config/herdr-app`.

`install.sh` builds the Go helper the panel runs (`shepherdr-spotify`); after
editing the `.go` files, run it again.

Its [`shepherdr-mcp`](#shepherdr-mcp) tools (in `mcp.json`) let an agent see
what's playing, search, play, queue, skip, set the volume, move playback to
another device, list playlists and their tracks, create playlists and add or
remove their songs. Spotify
has no recommendations any more, so the agent picks the tracks and Spotify
finds them. An agent can only change playlists it created; your own are
read-only to it (the panel can change them).

### shepherdr-browsers

Each agent that drives Chrome through browser-harness runs a daemon in the
background, and a daemon can outlive its browser by days. Open the panel from
the **Panels** menu: one row per daemon, with its state, name, kind (local, cdp
or cloud), how long it has been up, the page it is on, and the Herdr session
that started it. Click the session to go to it. That is who started the daemon,
which is all the harness records: several sessions can share one (`default`
above all), and the others don't show.

The state is a word: **connected** (green) has a browser, **waiting** (yellow)
waits for you to click Allow in Chrome's "Allow remote debugging?" popup,
**starting** (blue) is up but not answering yet (starting, connecting or busy),
**stale** (red, with an x) answers but has lost its browser, and **dead** (an
outline) is gone but left its files. The header counts the stale ones.

**Stop** stops the daemon (`BU_NAME=<name> browser-harness --reload`): the first
click turns it into **Stop?**, the second one within three seconds does it.
**Clean** deletes a gone one's files. Both first check the daemon is still the
one the row shows; if another took its name since, or a gone one came back,
nothing happens and the row says so. A failed stop says why there too. It pulls
every 20 seconds while the panel is shown; ↻ pulls now.

It assumes the harness's own folders (`~/.config/browser-harness`, or
`BH_HOME`). A daemon process of yours with no files there (run with another
`BH_HOME`, or its files deleted) shows as a **pid N** row with a **Kill** that
kills the process, after checking it is still the same one.

`daemons.sh` reads the harness's runtime folder and asks each daemon over its
own socket, so it never starts a daemon or Chrome. It runs with the harness's
own Python; without browser-harness installed the panel says so.

### shepherdr-mcp

One MCP server for every shepherdr mod, so each agent registers it once.
It has no tools of its own: an installed mod with an `mcp.json` next to its
`mod.json` brings them, named after the mod (`spotify_play`). A call runs the
command the tool names in the mod's folder and returns what it prints, so a
mod's tools can be written in anything. `mcp.json` is read on every call:
editing it or installing a mod needs no restart.

`install.sh` builds it at `mcp/shepherdr-mcp`. Register it once per agent:

```sh
claude mcp add --scope user shepherdr -- ~/shepherdr/mcp/shepherdr-mcp
codex mcp add shepherdr -- ~/shepherdr/mcp/shepherdr-mcp
```

An `mcp.json`:

```json
{ "tools": [ {
  "name": "spotify_play",
  "description": "Play a track, album or playlist",
  "inputSchema": { "type": "object", "properties": { "items": { "type": "array", "items": { "type": "string" } } } },
  "run": ["shepherdr-spotify", "play", "{items...}"],
  "timeout": 120
} ] }
```

In `run`, `{x}` becomes the argument `x`, and an element that names a missing
argument is left out; `{x...}` as a whole element becomes one element per item
of the array `x`. The first element is a file in the mod's folder, else a
command on `PATH`. A command that exits non-zero is reported to the agent as a
failed call. `timeout` is in seconds (default 60).

### shepherdr-tabs

A copy of Herdr's tab bar (`tabs` 0.1.18) with one **Panels** button added: it
opens a menu of our side panels and shows the name of the open one. Picking the
open one closes the side panel. Like Files and Changes, the side panel you open
is remembered per space. Being a copy, it doesn't get Herdr's later changes to
the tab bar.

### shepherdr-limits

The bar shows the limits of the focused pane's agent (in a pane without one, the
last agent's). Click it to see every provider and account and, where a provider
has several accounts, to pick the one the bar shows. A reading older than 15
minutes says how old it is.

With several Claude accounts, the bar follows the focused pane: focus a Claude
Code pane and it shows that pane's account (this needs the status line line
from [`shepherdr-pane`](#shepherdr-pane)). A pick from the menu holds until you focus another
Claude pane.

The pill at the end is the [auto-compact](#auto-compact) switch.

- **Claude:** `claude-usage.sh [config-dir]` asks Claude Code for its usage
  (the `/usage` data, Fable included). No prompt is sent and no tokens are spent.
  Accounts: `~/.claude` plus every `~/.claude-<name>` with a login.
- **Codex:** the latest `rate_limits` event in the session logs of `~/.codex`
  and every `~/.codex-<name>` (`CODEX_HOME`).
- **Antigravity:** needs `agy-statusline.sh` as agy's status line, in
  `~/.gemini/antigravity-cli/settings.json`:

  ```json
  "statusLine": { "type": "command", "command": "/Users/<you>/.config/herdr-app/mods/shepherdr-limits/agy-statusline.sh" }
  ```

### shepherdr-pane

The pane bar, with the agent's model, effort (green for low up to red for
max) and context left on the right, plus the account for Claude Code. It works
for Claude Code, Antigravity, pi and Codex, here or on another machine. The %
is the window left, and the bar empties with it. The small line on the bar is
where [auto-compact](#auto-compact) starts, or, when that's disabled and for pi, where the
agent compacts by itself. The color is how urgent it
is to compact: green in the model's sweet spot, yellow past it, orange at one
and a half times and red at twice it, or when the agent is about to compact by
itself (90% of the way). Those steps are a judgment, not a benchmark. Both tables are in
[`context.js`](panes/shepherdr-pane/context.js):

| Models | Sweet spot (estimate) | Closest model tested |
| --- | --- | --- |
| GPT (Codex) | 128k | GPT-5.6 Sol kept 80% of its score at 128k |
| Claude | 100k | Claude Opus 4.8 kept 80% at 64k, 73% at 96k, 67% at 128k |
| Gemini | 64k | Gemini 3.5 Flash kept 78% at 32k, 73% at 64k, 58% at 128k |

No vendor publishes quality by context length for the current models, so the
sweet spots are estimates from older ones: the state tracking scores of
[LEAPS](https://arxiv.org/abs/2610.25919), compared with each model's score at 8k.

| Agent | Compacts at | Source |
| --- | --- | --- |
| Codex | `model_auto_compact_token_limit` | its `config.toml`; the window when it isn't set |
| Claude Code | 217k | an estimate for `"autoCompactWindow": 250000` in its `settings.json`: [its docs](https://code.claude.com/docs/en/model-config) put it 33k below the window. 367k without the setting |
| Antigravity | 150k | `AGY_CLI_AUTO_COMPACT_OVERRIDE=150K` in the shell. About 512k without it, [measured by users](https://github.com/google-antigravity/antigravity-cli/issues/1812) |
| pi | the window | |

The bar doesn't read those two settings: with other values, change the numbers in
`context.js`.

#### Auto-compact

Agents compact by themselves only when they're nearly full, often in the middle of a
task. So when Claude Code, Codex or Antigravity finishes an answer with its context past
the model's sweet spot, the pane bar sends it `/compact` 5 minutes later. Answer before
then and it keeps the whole conversation. The pill at the end of the
[`shepherdr-limits`](#shepherdr-limits) bar sets it to **1 Min**, **5 Min** or
**Disabled**, for every agent, here or on another machine.

- It types the command, and presses Enter only if that's all the input holds. A message
  you left half-written stays, and the agent isn't compacted until the input is empty.
- An agent with background work still running counts as working.
- Only answers that finish while it's on count: not those from before Herdr started, nor
  in a tab you haven't opened since.
- The compaction is a turn of its own, so Herdr says the agent finished once more.

Claude Code, Antigravity and pi write `~/.cache/herdr-agents/<terminal>.json`
on the machine they run on. The bar reads Codex's own log directly.

`install.sh` does the pi and Antigravity part on the machine it runs on; run it
on each machine with agents (Herdr's app needn't be there).

- **Claude Code** tells only its status line command. In the script your
  `statusLine` runs, add the line below, where `$input` is the JSON Claude Code
  gave the script on stdin:

  ```sh
  printf '%s' "$input" | sh ~/.config/herdr-app/mods/shepherdr-pane/statusline.sh
  ```

- **Antigravity** the same way: `install.sh` sets its `statusLine` to
  `shepherdr-limits/agy-statusline.sh`, which calls it, unless Antigravity has
  a status line already.
- **pi**: `install.sh` links `pi-herdr.ts` into `~/.pi/agent/extensions/`. pi loads it when it starts.
- **Codex** needs no hook. The bar caches the open rollout path per pane
  and reads new, complete lines as the file grows. It watches local changes
  and checks the path every ten seconds. Remote panes and panes without a
  watcher poll every two seconds. After compaction, the bar waits for a new
  token count before showing a percentage.

  The bar looks for the shared server in Herdr's `CODEX_HOME` (default
  `~/.codex`). It uses `jq` and an explicit resume ID or, for a fresh
  session, a unique log started in the same directory within two seconds
  of launch. Switching conversations inside Codex can leave the original
  log open. The bar can keep showing that session with the shared server.
  With `--no-daemon` and multiple open logs, it uses `jq` to exclude
  subagents and hides the indicator unless one conversation remains.

  The percentage follows [Codex's calculation](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/protocol/src/protocol.rs#L2627-L2667).
  It excludes a 12,000-token baseline from both usage and capacity. The token
  count beside it includes that baseline.

A pane shows its line after the agent's next reply there.

### shepherdr-status

Click the cup next to the machine's name to pick **On** (stay awake),
**Agent** (stay awake while an agent on that machine is working) or **Off**
(sleep as usual). Each machine has its own setting, which holds whichever space
is shown. The cup turns yellow while it keeps the machine awake. It holds a
90-second lock there (`caffeinate -i` on macOS, `systemd-inhibit` on Linux) and
renews it every minute, so after **Off**, or when Herdr quits, the machine sleeps
again within a minute and a half. It stops idle sleep only: closing a MacBook's lid
still sleeps it, unless it's on power with an external display.

### shepherdr-toast

Herdr's agent notifications say "Claude finished" over "space / tab". This one
leads with the conversation's title (in the color of its dot), then the machine (blue) and space, then
the agent. Other notifications look as before.

### shepherdr-claude-account

Each Claude account is a config folder: `~/.claude` plus `~/.claude-<name>`.
Add one with `CLAUDE_CONFIG_DIR=~/.claude-<name> claude auth login`, then run
`overlays/shepherdr-claude-account/share.sh ~/.claude-<name>`. It links the conversations,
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
file, accounts keep their folder names. Changes show within a minute.

## Conversations that come back after a reboot

Herdr brings a kept terminal back after a reboot or a crash, but as an empty
shell: Claude Code, Antigravity and Codex don't tell it how to reopen their
conversation ([Program Resume Protocol](https://www.superlogical.com/rex/docs/build/program-resume)).
`resume/report.sh` tells it for them, so the tab comes back in the same
conversation: `claude --resume <id>` (on the same account, with the flags it
was started with, such as `--model`), `agy --conversation <id>` or
`codex resume <id>`, run in a new shell in the same folder.

`install.sh` sets it up on the machine it runs on (needs `jq`):

- **Claude Code:** a `SessionStart` hook in the `settings.json` of every account.
- **Codex:** a `SessionStart` hook in `~/.codex/hooks.json`. Codex skips a new
  hook until you trust it: type `/hooks` in Codex once. And start Codex as
  `codex --no-daemon`: without it Codex's shared background server runs the
  hook, and that can't tell which tab the conversation is in, so nothing is
  reported.
- **Antigravity:** nothing more: `agy-statusline.sh` calls it.

It works for conversations started after that, in a terminal Herdr keeps
(`hc keep`, as Herdr's tabs are). What to expect:

- A conversation with no message yet has nothing to reopen: the tab comes back
  as a shell (after Claude Code says it found no such conversation).
- An agent you quit stays quit.
- Antigravity and Codex come back without the flags they were started with
  (but for Codex's `--no-daemon`).
- Codex reports when you send a message, not when it starts: a tab that came
  back is covered again from the next message you send it.
- Claude Code in your home folder comes back at its "trust this folder?" question.
- Every tab's agent starts at once.

## Editing

Edit a mod here and save: watchman (set up by `install.sh`) runs `reload.sh`,
which touches the mod's link so Herdr reloads it. Without watchman, run
`touch -h ~/.config/herdr-app/mods/<mod>`. Check a mod with
`herdr-app check ~/.config/herdr-app/mods/<mod>`.

`config/` is my own Herdr setup (keys, settings, layout, theme).
`./install.sh --config` links it into `~/.config/herdr-app` (keeping any
file there as `<file>.orig`); you probably want your own instead.
