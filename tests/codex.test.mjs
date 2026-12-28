// node --test tests/codex.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { CodexSession, codexLeft } from "../panes/shepherdr-pane/codex.js";

const line = (type, payload) => JSON.stringify({ type, payload }) + "\n";
const turn = line("turn_context", { model: "model", effort: "high" });
const usage = tokens => line("event_msg", { type: "token_count", info: {
  last_token_usage: { total_tokens: tokens }, model_context_window: 258400,
} });

// Substitute terminal discovery and watcher notifications. Execute the actual
// shell reader on temporary rollouts, including the macOS or Linux stat call.
function fixture(t, terminal = "machine/t1") {
  const dir = mkdtempSync(join(tmpdir(), "codex test "));
  const env = { ...process.env, PATH: dir + ":" + process.env.PATH };
  const home = join(dir, "sessions", "codex-work");
  mkdirSync(join(home, "sessions"), { recursive: true });
  const f = { path: join(home, "sessions", "rollout-1.jsonl"), pid: 1, finds: 0, offsets: [], watches: 0 };
  const session = new CodexSession(terminal, {
    hc: async () => ({ stdout: JSON.stringify({ foreground: { pid: f.pid } }) }),
    exec(tool, args, { on }) {
      assert.equal(on, terminal === "t1" ? null : "machine");
      if (args[3] === String(f.pid)) { f.finds++; return { stdout: f.path }; }
      f.offsets.push(Number(args.at(-1)));
      const { status, stdout } = spawnSync(tool, args, { env, encoding: "utf8" });
      return { code: status, stdout };
    },
    readTextFile: async path => path === join(home, "models_cache.json")
      ? JSON.stringify({ models: [{ slug: "model", display_name: "Model" }] })
      : path === join(home, "config.toml") ? f.config ?? null : null,
    watchFolder() {
      f.watches++;
      if (f.failWatch) throw new Error("watch limit");
      const pending = new Promise(resolve => { f.signal = resolve; });
      pending.cancel = () => { f.cancelled = true; f.signal([]); };
      return pending;
    },
  });
  t.after(() => { session.stop(); rmSync(dir, { recursive: true }); });
  f.read = () => session.read({ spawn: task => task() });
  f.tail = script => writeFileSync(join(dir, "tail"), "#!/bin/sh\n" + script, { mode: 0o755 });
  f.recheck = () => { session.checkAt = 0; };
  return f;
}

test("uses the Codex baseline and clamps the remaining percentage", () => {
  assert.equal(codexLeft(10_000, 258_400), 100);
  assert.equal(codexLeft(135_200, 258_400), 50);
  assert.equal(codexLeft(236_000, 258_400), 9);
  assert.equal(codexLeft(300_000, 258_400), 0);
  assert.equal(codexLeft(10_000, 12_000), 0);
});

// Run the pane with Herdr's host imports supplied by the test.
function paneFixture() {
  const foreground = { stdout: '{"foreground":{"pid":1}}' };
  const f = { app: "codex", terminal: "t1", foreground, lookup: foreground, watches: 0 };
  const source = readFileSync(new URL("../panes/shepherdr-pane/main.js", import.meta.url), "utf8");
  const Pane = runInNewContext(source.replace(/^import .*$/gm, "").replace("export default ", "") + "\nPane", {
    View: class {}, CodexSession, hc: () => f.lookup,
    exec: (_, args) => ({ stdout: args[3] === "1" ? "/sessions/log" : "id 0\n42\n" + turn + usage(42_000) }),
    home: () => "/home", appHome: () => "/app",
    readTextFile: async path => path.includes("/herdr-agents/") ? f.status : "{}",
    watchFolder() {
      f.watches++;
      const { promise, resolve } = Promise.withResolvers();
      promise.cancel = () => { f.watches--; resolve([]); };
      return promise;
    },
  });
  const pane = f.pane = new Pane();
  pane.me = () => f;
  const cx = { notify() {}, spawn: task => task(cx) };
  f.read = () => {
    let work;
    pane.read({ ...cx, spawn(task) { work = task(cx); } });
    return work;
  };
  return f;
}

test("leaving Codex clears the bar and cancels both current and late watches", async t => {
  const f = paneFixture();
  await f.read();
  assert.equal(f.pane.agentInfo.tokens, 42_000);
  assert.equal(f.watches, 1);
  const later = Date.now() + 10_000;
  t.mock.method(Date, "now", () => later);
  const lookup = Promise.withResolvers();
  f.lookup = lookup.promise;
  const pending = f.read();
  f.app = "shell";
  assert.equal(f.pane.info({}, f), null);
  f.read();
  assert.equal(f.pane.agentInfo, null);
  assert.equal(f.watches, 0);
  lookup.resolve(f.foreground);
  await pending;
  assert.equal(f.pane.agentInfo, null);
  assert.equal(f.watches, 0);
});

test("a late Codex error cannot stop the next terminal's watcher", async () => {
  const f = paneFixture();
  const lookup = Promise.withResolvers();
  f.lookup = lookup.promise;
  const pending = f.read();
  f.terminal = "t2";
  f.lookup = f.foreground;
  await f.read();
  lookup.reject(new Error("disconnected"));
  await pending;
  assert.equal(f.pane.agentInfo.tokens, 42_000);
  assert.equal(f.watches, 1);
  f.app = "shell";
  f.read();
});

test("returning to the same agent ignores its earlier status read", async () => {
  const f = paneFixture();
  f.app = "pi";
  const status = Promise.withResolvers();
  f.status = status.promise;
  const pending = f.read();
  f.app = "shell";
  f.read();
  f.app = "pi";
  f.status = '{"model":"new"}';
  await f.read();
  status.resolve('{"model":"old"}');
  await pending;
  assert.equal(f.pane.agentInfo.model, "new");
});

test("caches remote paths, reads complete bytes once and handles compaction", async t => {
  const f = fixture(t);
  const prefix = turn + line("response_item", { message: "café 🐾" });
  writeFileSync(f.path, prefix + usage(42_000).slice(0, -1));
  const first = await f.read();
  assert.equal(first.model, "Model");
  assert.equal(first.tokens, null);
  appendFileSync(f.path, "\n");
  const second = await f.read();
  assert.equal(second.tokens, 42_000);
  assert.equal(await f.read(), second);
  assert.deepEqual(f.offsets, [0, Buffer.byteLength(prefix), Buffer.byteLength(prefix + usage(42_000))]);
  appendFileSync(f.path, line("event_msg", { type: "token_count", info: null }));
  assert.equal((await f.read()).tokens, 42_000);
  appendFileSync(f.path, usage(230_000) + line("compacted", {}));
  assert.equal((await f.read()).tokens, null);
  appendFileSync(f.path, usage(21_000) + usage(22_000));
  assert.equal((await f.read()).tokens, 22_000);
  assert.equal(f.finds, 1);
  assert.equal(f.watches, 0);
});

test("only rollout records can change the model or usage, even with nested MCP results", async t => {
  const f = fixture(t);
  const stamped = row => '{"timestamp":"2026-12-14T10:21:44.300Z","ordinal":1,' + row.slice(1);
  writeFileSync(f.path, stamped(turn) + stamped(usage(42_000)));
  const first = await f.read();
  assert.equal(first.model, "Model");
  assert.equal(first.tokens, 42_000);
  for (const row of [line("compacted", {}), turn, usage(1)]) {
    appendFileSync(f.path, line("event_msg", { type: "mcp_tool_call_end", result: JSON.parse(row) }));
    assert.equal(await f.read(), first);
  }
  appendFileSync(f.path, stamped(line("compacted", {})));
  assert.equal((await f.read()).tokens, null);
});

test("reads where Codex compacts from its config", async t => {
  for (const [config, compactAt] of [
    ['model = "m"\nmodel_auto_compact_token_limit = 233_000\n', 233_000],
    ["# model_auto_compact_token_limit = 1\n", null],
    [undefined, null],
  ]) {
    const f = fixture(t);
    f.config = config;
    writeFileSync(f.path, turn + usage(42_000));
    assert.equal((await f.read()).compactAt, compactAt);
  }
});

test("failed or short reads discard cached usage and retry from the beginning", async t => {
  for (const script of ["exit 1", 'command -p tail "$@"; exit 1', "printf x"]) {
    const f = fixture(t);
    writeFileSync(f.path, turn + usage(42_000));
    assert.equal((await f.read()).tokens, 42_000);
    appendFileSync(f.path, usage(43_000));
    f.tail(script);
    assert.equal(await f.read(), null);
    f.tail('command -p tail "$@"');
    assert.equal((await f.read()).tokens, 43_000);
    assert.equal(f.offsets.at(-1), 0);
  }
});

test("a failed initial tail does not trigger a full scan", async t => {
  const f = fixture(t);
  writeFileSync(f.path, line("response_item", { data: "x".repeat(600_000) }) + turn + usage(42_000));
  f.tail('[ "$2" = +1 ] || exit 1\ncommand -p tail "$@"');
  assert.equal(await f.read(), null);
});

test("legacy compaction completion preserves the recomputed usage across polls", async t => {
  const checkpoint = line("compacted", {}) + turn + usage(21_000);
  const done = line("event_msg", { type: "context_compacted" });
  const f = fixture(t);
  writeFileSync(f.path, turn + usage(230_000) + checkpoint + done);
  assert.equal((await f.read()).tokens, 21_000);
  appendFileSync(f.path, checkpoint);
  assert.equal((await f.read()).tokens, 21_000);
  appendFileSync(f.path, done);
  assert.equal((await f.read()).tokens, 21_000);
});

test("ignores sibling writes, catches missed notifications and follows same-PID switches", async t => {
  const f = fixture(t, "t1");
  writeFileSync(f.path, turn + usage(20_000));
  await f.read();
  f.signal([f.path + ".other"]);
  await Promise.resolve();
  await f.read();
  assert.equal(f.offsets.length, 1);
  appendFileSync(f.path, usage(35_000));
  f.signal([f.path]);
  await Promise.resolve();
  assert.equal((await f.read()).tokens, 35_000);
  assert.equal(f.finds, 1);
  appendFileSync(f.path, usage(50_000));
  f.recheck();
  assert.equal((await f.read()).tokens, 50_000);
  f.path += ".new";
  writeFileSync(f.path, turn);
  f.recheck();
  assert.equal((await f.read()).tokens, null);
  assert.ok(f.cancelled);
});

test("polls after a failed watch and resets on truncation, replacement or a new PID", async t => {
  const f = fixture(t, "t1");
  f.failWatch = true;
  writeFileSync(f.path, turn + usage(30_000));
  await f.read();
  writeFileSync(f.path, turn);
  assert.equal((await f.read()).tokens, null);
  writeFileSync(f.path + ".new", turn + usage(50_000));
  renameSync(f.path + ".new", f.path);
  assert.equal((await f.read()).tokens, 50_000);
  f.pid++;
  f.path += ".missing";
  assert.equal(await f.read(), null);
  assert.equal(f.finds, 2);
});

test("finds a turn outside the initial tail and retains it across later writes", async t => {
  const f = fixture(t);
  writeFileSync(f.path, turn + line("response_item", { data: "x".repeat(600_000) }) + usage(30_000));
  const info = await f.read();
  assert.equal(info.model, "Model");
  assert.equal(info.tokens, 30_000);
  appendFileSync(f.path, line("response_item", {}) + usage(31_000));
  assert.equal((await f.read()).effort, "high");
});

test("counts survive same-model turns and clear on every model switch in a batch", async t => {
  const f = fixture(t);
  const other = line("turn_context", { model: "other" });
  writeFileSync(f.path, turn + usage(20_000) + other);
  const first = await f.read();
  assert.equal(first.model, "other");
  assert.equal(first.tokens, null);
  assert.equal(first.window, null);
  appendFileSync(f.path, usage(21_000) + other);
  assert.equal((await f.read()).tokens, 21_000);
  appendFileSync(f.path, turn + other);
  assert.equal((await f.read()).tokens, null);
  appendFileSync(f.path, usage(22_000) + turn);
  assert.equal((await f.read()).tokens, null);
  appendFileSync(f.path, usage(23_000) + other + usage(24_000));
  assert.equal((await f.read()).tokens, 24_000);
});

test("a count before the first turn in the tail belongs to the earlier model", async t => {
  const padding = line("response_item", { data: "x".repeat(600_000) });
  const other = line("turn_context", { model: "other" });
  for (const next of [turn, other]) {
    const f = fixture(t);
    writeFileSync(f.path, turn + padding + usage(20_000) + next);
    assert.equal((await f.read()).tokens, next === turn ? 20_000 : null);
  }
});

function discovery(t) {
  const home = mkdtempSync(join(tmpdir(), "codex daemon "));
  t.after(() => rmSync(home, { recursive: true }));
  const env = { ...process.env, CODEX_HOME: home, PATH: home + ":" + process.env.PATH, TZ: "UTC" };
  mkdirSync(join(home, "app-server-daemon"));
  writeFileSync(join(home, "app-server-daemon/daemon.pid"), '{"pid":99999997}');
  const stub = (name, command) => writeFileSync(join(home, name), "#!/bin/sh\n" + command, { mode: 0o755 });
  stub("pgrep", "exit 1");
  stub("ps", "echo 'Mon Dec 14 10:21:43 2026'");
  stub("lsof", 'if [ "$4" = 99999997 ]; then for f in "$CODEX_HOME"/rollout-*; do echo "n$f"; done; fi');
  const foreground = { pid: 99999998, cwd: "/project", argv: ["codex"] };
  const session = new CodexSession("machine/t1", {
    hc: async () => ({ stdout: JSON.stringify({ foreground }) }),
    exec(tool, args) {
      const { status, stdout } = spawnSync(tool, args, { env, encoding: "utf8" });
      return { code: status, stdout };
    },
  });
  let now = 0;
  const lookup = async (elapsed = 10_000) => {
    now += elapsed;
    await session.locate({}, now);
    return session.path;
  };
  const create = (id, metadata = {}) => {
    const path = join(home, "rollout-" + id + ".jsonl");
    writeFileSync(path, line("session_meta", { id, cwd: foreground.cwd, originator: "codex-tui", timestamp: "2026-12-14T10:21:44.300Z", ...metadata }));
    return path;
  };
  return { home, stub, foreground, lookup, create };
}

const id = "01234567-1234-1234-1234-123456789abc";
const other = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

test("fresh daemon discovery uses Codex's working directory on the terminal machine", async t => {
  const { home, foreground, lookup, create } = discovery(t);
  foreground.cwd = join(home, "a");
  mkdirSync(foreground.cwd);
  const dir = join(home, "b");
  mkdirSync(dir);
  const original = create(id);
  const target = create(other, { cwd: realpathSync(dir) });
  for (const args of [["-C", dir], ["--cd=../b"], ["-C../b"], ["prompt", "--cd", "../b"]]) {
    foreground.argv = ["codex", ...args];
    assert.equal(await lookup(), target, args.join(" "));
  }
  foreground.argv = ["codex", "--", "--cd", dir];
  assert.equal(await lookup(), original);
  foreground.argv = ["codex", "-C", "missing"];
  assert.equal(await lookup(), null);
});

test("fresh daemon discovery excludes unrelated sessions in the same directory", async t => {
  for (const metadata of [
    { timestamp: "2026-12-14T10:21:42.000Z" }, { timestamp: "2026-12-14T10:21:46.000Z" },
    { originator: "codex-exec" }, { parent_thread_id: id },
  ]) {
    const { create, lookup } = discovery(t);
    create(other, metadata);
    assert.equal(await lookup(), null);
    const root = create(id);
    assert.equal(await lookup(), root);
  }
});

test("a child daemon still needs a matching rollout for the requested session", async t => {
  const { foreground, stub, lookup, create } = discovery(t);
  stub("pgrep", "echo 99999997");
  foreground.argv = ["codex", "resume", id];
  create(other);
  assert.equal(await lookup(), null);
  const target = create(id);
  assert.equal(await lookup(), target);
});

test("embedded launches can find a direct child without daemon metadata", async t => {
  const { home, foreground, stub, lookup, create } = discovery(t);
  foreground.argv = ["codex", "--profile", "local"];
  stub("pgrep", "echo 99999997");
  const target = create(id);
  assert.equal(await lookup(), null);
  rmSync(join(home, "app-server-daemon/daemon.pid"));
  assert.equal(await lookup(), target);
});

test("daemon discovery requires a unique launch or an explicit resume ID", async t => {
  const { foreground, lookup, create } = discovery(t);
  const path = create(id);
  create(other, { cwd: "/elsewhere" });
  for (const args of [
    ["--no-daemon"], ["--no-daemon", "resume", id], ["resume"], ["resume", "--last"],
    ["resume", "--last", id], ["resume", "--no-alt-screen", "--last", id], ["resume", id, "--last"],
    ["resume", "--model", id], ["resume", "--model", "gpt-5.4", "named-session", id],
    ["--profile=local"], ["-p", "local"], ["resume", "-plocal", id],
    ["--strict-config"], ["resume", id, "--dangerously-bypass-hook-trust"],
    ["-c", "model=gpt-5.4"], ["--config=tui.fullscreen_transcript=1"],
    ["resume", "-cfeatures.foo.bar=true", id], ["--config", 'features.foo="true"'],
    ["resume", "--unknown", id], ["--unknown", "resume", id], ["resume", "-m", "--", id],
    ["--worktree"], ["--cloud"], ["--remote", "unix://"], ["resume", id, "--remote=unix://"],
    ["agents"], ["fork"], ["fork", "--all"], ["resume", "{" + id], ["resume", "urn:uuid:" + id.replaceAll("-", "")],
    ["prompt", "agents"], ["prompt", "fork"], ["prompt", "resume"],
    ["resume", "--image", "a.png", id], ["resume", "-i", id, other],
  ]) {
    foreground.argv = ["codex", ...args];
    assert.equal(await lookup(), null, args.join(" "));
  }
  for (const args of [
    [], ["--model", "resume", other], ["--", "resume", other], ["--", "--no-daemon"],
    ["-c", "features.shell_tool=true"], ["--config=tui.fullscreen_transcript=false"],
    ["-csuppress_unstable_features_warning=true"], ["-c", "use_legacy_landlock = false"],
    ["--", "agents"], ["--", "fork"],
  ]) {
    foreground.argv = ["codex", ...args];
    assert.equal(await lookup(), path, args.join(" "));
  }
  create("concurrent");
  assert.equal(await lookup(9_999), path);
  assert.equal(await lookup(1), null);
  foreground.argv = ["codex", "prompt", "resume", id];
  assert.equal(await lookup(), path);
  foreground.argv = ["codex", "prompt", "resume", "--", id];
  assert.equal(await lookup(), path);
  foreground.argv = ["codex", "-C", "resume", "resume", id];
  assert.equal(await lookup(), path);
  for (const args of [
    [id], ["-m", "gpt-5.4", id], ["--no-alt-screen", id],
    ["--add-dir", other, "--model=gpt-5.4", id, "prompt"], ["-mgpt-5.4", "--", id],
    [id.toUpperCase()], [id, "--", "--last"], ["--", id, "--no-daemon"],
    [id.replaceAll("-", "")], ["{" + id + "}"], ["urn:uuid:" + id],
    ["--image", "a.png", "b.png", "--", id], ["-i", "a.png", other, "--yolo", id],
    ["--not-so-yolo", "--image=a.png", id],
  ]) {
    foreground.argv = ["codex", "resume", ...args];
    assert.equal(await lookup(), path, args.join(" "));
  }
});

test("reverted rollouts match only a unique thread ID", async t => {
  const { home, foreground, lookup, create } = discovery(t);
  const path = join(home, `rollout-2026-12-14T10-21-44-${id}_${other}.jsonl`);
  renameSync(create(id), path);
  assert.equal(await lookup(), path);
  foreground.argv = ["codex", "resume", other];
  assert.equal(await lookup(), null);
  foreground.argv = ["codex", "resume", id];
  assert.equal(await lookup(), path);
  create(id);
  assert.equal(await lookup(), null);
});

test("direct discovery drops parked roots and ignores subagents on the same PID", async t => {
  const { foreground, stub, lookup, create } = discovery(t);
  foreground.argv = ["codex", "--no-daemon", "resume", "--last"];
  stub("lsof", 'if [ "$4" = 99999998 ]; then for f in "$CODEX_HOME"/rollout-*; do echo "n$f"; done; fi');
  const first = create("root-a");
  assert.equal(await lookup(), first);
  const second = create("root-b");
  assert.equal(await lookup(), null);
  rmSync(first);
  create("child", { parent_thread_id: "root-b" });
  assert.equal(await lookup(), second);
});
