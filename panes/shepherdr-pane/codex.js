// Match TokenUsage::percent_of_context_window_remaining in Codex, against the
// tokens where it compacts. The label beside the percentage still shows the raw
// count, including the baseline.
export function codexLeft(tokens, window) {
  const baseline = 12_000;
  if (window <= baseline) return 0;
  const capacity = window - baseline;
  const used = Math.max(0, tokens - baseline);
  return Math.round((Math.max(0, capacity - used) / capacity) * 100);
}

// Only options compatible with local daemon discovery. Stop on --last,
// --no-daemon, --remote, --cloud, --worktree or anything unknown.
const FLAGS = [
  "--all", "--include-non-interactive", "--oss",
  "--approve-for-me", "--dangerously-bypass-approvals-and-sandbox",
  "--yolo", "--not-so-yolo", "--search", "--no-alt-screen",
];
const OPTIONS = [
  "-c", "--config", "--enable", "--disable", "--remote-auth-token-env", "--env",
  "-i", "--image", "-m", "--model", "--local-provider", "-s", "--sandbox",
  "-C", "--cd", "--add-dir", "-a", "--ask-for-approval",
];
// Only recognize simple daemon-compatible booleans. Leave TOML tables to direct lookup.
const DAEMON_OVERRIDE = /^(features\.[\w-]+|use_legacy_landlock|tui\.fullscreen_transcript|suppress_unstable_features_warning)\s*=\s*(true|false)$/;

function daemonLookup(argv) {
  const off = { id: "off" };
  const positional = [];
  let cd = "";
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      if (positional[0] === "resume" || positional[0] === "fork") positional.push(argv[i + 1]);
      break;
    }
    if (!arg.startsWith("-")) {
      // Codex accepts an initial prompt before the interactive subcommand.
      if (positional.length || ["resume", "agents", "fork"].includes(arg)) positional.push(arg);
      continue;
    }
    if (FLAGS.includes(arg)) continue;
    const option = arg.startsWith("--") ? arg.split("=", 1)[0] : arg.slice(0, 2);
    if (!OPTIONS.includes(option)) return off;
    if (arg === option && argv[i + 1]?.startsWith("-")) return off;
    const value = arg === option ? argv[++i] : arg.slice(option.length).replace(/^=/, "");
    if (!value) return off;
    if ((option === "-c" || option === "--config") && !DAEMON_OVERRIDE.test(value.trim())) return off;
    if (option === "-C" || option === "--cd") cd = value;
    // A separate image list consumes all files up to the next option or --.
    if (arg === "-i" || arg === "--image") {
      while (i + 1 < argv.length && !argv[i + 1].startsWith("-")) i++;
    }
  }
  const [command, target] = positional;
  if (command === "agents" || (command === "fork" && !target)) return off;
  if (command !== "resume") return { id: "", cd };
  // Codex accepts compact, braced and URN UUIDs. Rollout names use hyphens.
  if (!target) return off;
  let id = target;
  if (/^[\da-f]{32}$/i.test(id)) id = id.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
  else if (id.startsWith("{") && id.endsWith("}")) id = id.slice(1, -1);
  else if (id.startsWith("urn:uuid:")) id = id.slice(9);
  return /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ? { id: id.toLowerCase() } : off;
}

// Run on the terminal's machine. Only look up open files on discovery and
// periodic revalidation: /new and /resume can change the log without a new PID.
const FIND = String.raw`logs() {
  if [ -d "/proc/$1/fd" ]; then
    ls -l "/proc/$1/fd" 2>/dev/null | sed -n 's|^.* -> \(/.*/rollout-.*\.jsonl\)$|\1|p'
  else
    lsof -nP -Fn -p "$1" 2>/dev/null | sed -n 's|^n\(/.*/rollout-.*\.jsonl\)$|\1|p'
  fi
}
only_path() {
  awk '!seen[$0]++ { path = $0; n++ } END { if (n == 1) print path }'
}
# The TUI that started the shared daemon can still list it as a child.
home=$CODEX_HOME
[ -n "$home" ] || home=$HOME/.codex
daemon=$(jq -re '.pid | numbers' "$home/app-server-daemon/daemon.pid" 2>/dev/null) || daemon=
for p in "$1" $(pgrep -P "$1"); do
  [ "$p" = "$daemon" ] && continue
  files=$(logs "$p")
  [ -n "$files" ] || continue
  file=$(printf '%s\n' "$files" | only_path)
  if [ -n "$file" ]; then printf '%s\n' "$file"; exit 0; fi

  # A parked session may still be open after /resume. Exclude subagents
  # and leave the pane blank if more than one root remains.
  roots=$(printf '%s\n' "$files" | while IFS= read -r file; do
    parent=$(head -n1 "$file" | jq -er 'select(.type == "session_meta") | .payload.parent_thread_id // ""') || exit 1
    if [ -z "$parent" ]; then printf '%s\n' "$file"; fi
  done) || exit 0
  printf '%s\n' "$roots" | only_path
  exit 0
done

# In daemon mode the server owns every pane's files. Prefer an explicit
# resume ID. For a fresh TUI require a unique launch-time and folder match.
[ "$3" = off ] && exit 0
[ -n "$daemon" ] || exit 0
files=$(logs "$daemon")
[ -n "$files" ] || exit 0
id=$3
if [ -z "$id" ]; then
  cwd=$2
  if [ -n "$4" ]; then
    case "$4" in
      /*) cwd=$4 ;;
      *) [ -n "$cwd" ] || exit 0; cwd=$cwd/$4 ;;
    esac
    cwd=$(cd -P "$cwd" 2>/dev/null && pwd -P) || exit 0
  fi
  # Use English month names for ps/date, after lsof has printed UTF-8 paths.
  started=$(LC_ALL=C ps -p "$1" -o lstart=) || exit 0
  if [ -d /proc/self/fd ]; then
    since=$(LC_ALL=C date -d "$started" +%s) || exit 0
  else
    since=$(LC_ALL=C date -j -f '%a %b %e %T %Y' "$started" +%s 2>/dev/null) || exit 0
  fi
  id=$(printf '%s\n' "$files" | while IFS= read -r file; do
    head -n1 "$file"
  done | jq -rs --arg cwd "$cwd" --argjson start "$since" '
    [.[] | select(.type == "session_meta") | .payload
      | select(.originator == "codex-tui" and .cwd == $cwd and .parent_thread_id == null)
      | select((.timestamp | sub("[.].*";"Z") | fromdateiso8601) - $start | . >= 0 and . <= 2)
      | .id] | unique | if length == 1 then .[0] else empty end')
fi
# Reverted threads append _<rollout-id> after the thread ID.
[ -n "$id" ] && printf '%s\n' "$files" | jq -Rr --arg id "$id" '
  select(split("/")[-1] | rtrimstr(".jsonl") | split("_")[0] | endswith("-" + $id))' | only_path`;

// Snapshot the length before reading. LC_ALL=C makes awk count bytes even
// with UTF-8 text. Leave the offset before any unfinished final JSON line.
// On first attachment try a short tail, then look further back if needed.
const READ = String.raw`export LC_ALL=C
file=$1 previous=$2 model=$3 start=$4
if [ -d /proc/self/fd ]; then
  meta=$(stat -Lc '%d:%i %s' "$file") || exit 1
else
  meta=$(stat -Lf '%d:%i %z' "$file") || exit 1
fi
set -- $meta
size=$2
if [ "$previous" != "$1" ] || [ "$start" -gt "$size" ]; then start=0; fi
if [ "$start" = 0 ]; then model=; fi
printf '%s %s\n' "$1" "$start"
if [ "$size" = "$start" ]; then printf '%s\n' "$start"; exit 0; fi
scan() {
  # /bin/sh may lack pipefail. Append a non-JSON byte only on success,
  # directly after any unfinished line so it never advances the offset.
  { tail -c "+$(($1 + 1))" "$file" && printf '\001\n'; } |
  awk -v pos="$1" -v size="$size" -v skip="$2" -v model="$model" '
    BEGIN { offset = pos }
    /\001$/ { complete = pos + length($0) - 1 >= size; next }
    {
      pos += length($0) + 1
      if (pos > size) next
      offset = pos
      if (skip && NR == 1) next
    }
    # Only flat timestamp and ordinal fields precede the rollout type.
    /^\{[^{]*"type":"turn_context"/ {
      if (match($0, /"model":"[^"]+"/)) {
        slug = substr($0, RSTART + 9, RLENGTH - 10)
        # A count before the first known model needs a longer scan.
        if (slug != model) count = model != "" ? "clear" : ""
        model = slug
      }
      turn = $0
      next
    }
    # The legacy context_compacted event can follow the new token count.
    /^\{[^{]*"type":"compacted"/ { count = "clear"; next }
    /^\{[^{]*"type":"event_msg","payload":\{"type":"token_count"/ && /"last_token_usage":\{/ { count = $0 }
    END {
      if (!complete) exit 1
      if (skip && (!turn || !count)) exit 3
      printf "%.0f\n%s\n%s\n", offset, turn, count
    }'
}
if [ "$start" = 0 ] && [ "$size" -gt 524288 ]; then
  scan "$((size - 524288))" 1 && exit 0
  [ "$?" = 3 ] || exit 1
fi
scan "$start" 0`;

export class CodexSession {
  constructor(terminal, { hc, exec, readTextFile, watchFolder }) {
    this.terminal = terminal;
    this.on = terminal.includes("/") ? terminal.split("/")[0] : null;
    this.hc = hc;
    this.run = (script, ...args) => exec("/bin/sh", ["-c", script, "sh", ...args], { on: this.on, timeout: 5000 });
    this.readTextFile = readTextFile;
    this.watchFolder = watchFolder;
  }

  stop() {
    this.pending?.cancel();
    this.pending = null;
    this.checkAt = 0;
    this.path = null;
    this.cursor = null;
    this.info = null;
  }

  // Coalesce a burst of writes into one read on the pane's next tick.
  // A remote folder or a failed watch falls back to polling every tick.
  watch(cx) {
    const path = this.path;
    const dir = path.slice(0, path.lastIndexOf("/"));
    cx.spawn(async () => {
      try {
        while (this.path === path) {
          const pending = this.pending = this.watchFolder(dir);
          const paths = await pending;
          if (this.pending !== pending) return;
          if (paths.includes(path) || paths.includes(dir)) this.dirty = true;
        }
      } catch {
        if (this.path === path) this.pending = null;
      }
    });
  }

  async locate(cx, now) {
    const { foreground } = JSON.parse((await this.hc(["get", this.terminal, "--json"])).stdout);
    const pid = foreground?.pid;
    if (pid !== this.pid) this.stop();
    if (!pid || now < this.checkAt) return;

    const { id, cd = "" } = daemonLookup(foreground.argv ?? []);
    const result = await this.run(FIND, String(pid), foreground.cwd ?? "", id, cd);
    const path = result.stdout.trim();
    if (path !== this.path) this.stop();
    this.pid = pid;
    this.checkAt = now + 10_000;
    if (!path) return;
    this.path = path;
    if (!this.on && !this.pending) this.watch(cx);
  }

  async read(cx) {
    const now = Date.now();
    if (this.pending && !this.dirty && now < this.checkAt) return this.info;
    this.dirty = false;
    await this.locate(cx, now);
    if (!this.path) return null;

    const { code, stdout } = await this.run(READ, this.path, this.cursor?.id ?? "",
      this.info?.slug ?? "", String(this.cursor?.offset ?? 0));
    if (code) { this.stop(); return null; }
    const [header, offset, turnLine, countLine] = stdout.split("\n");
    const [id, start] = header.split(" ");
    if (!id || !/^\d+$/.test(offset)) { this.stop(); return null; }
    if (start === "0") this.info = null;
    this.cursor = { id, offset: Number(offset) };
    if (!turnLine && !countLine) return this.info;
    const next = { ...this.info };
    if (turnLine) {
      const turn = JSON.parse(turnLine).payload;
      if (next.slug !== turn.model) {
        next.slug = next.model = turn.model;
        next.tokens = next.window = null;
        const sessions = this.path.lastIndexOf("/sessions/");
        if (sessions >= 0) {
          const home = this.path.slice(0, sessions);
          try {
            const cache = JSON.parse(await this.readTextFile(home + "/models_cache.json", { on: this.on }));
            next.model = cache?.models?.find(m => m.slug === turn.model)?.display_name || turn.model;
          } catch {} // A model slug is enough when the cache is unavailable.
          const config = await this.readTextFile(home + "/config.toml", { on: this.on }).catch(() => null);
          const limit = config?.match(/^model_auto_compact_token_limit\s*=\s*([\d_]+)/m)?.[1];
          next.compactAt = limit ? Number(limit.replaceAll("_", "")) : null;
        }
      }
      next.effort = turn.effort;
    }
    if (countLine) {
      const info = countLine === "clear" ? null : JSON.parse(countLine).payload.info;
      next.tokens = info?.last_token_usage?.total_tokens ?? null;
      next.window = info?.model_context_window ?? null;
    }
    this.info = next.model || next.window ? next : null;
    return this.info;
  }
}
