#!/bin/sh
# Prints the browser-harness daemons on this computer as one JSON array: every
# name with a socket or pid file in the harness's runtime folder, plus any of
# your daemon processes left with neither. Each one is
#   { "name", "pid", "alive", "started", "kind", "connected", "state", "title", "url", "terminal" }
# with `started` in Unix seconds, `name` null for a process with no files, and
# `terminal` the Herdr terminal it was started from (HC_TERMINAL_ID in its
# environment), or null. That is who started it, not everyone who uses it.
# `state` is one of:
#   connected  it answers and has a browser
#   stale      it answers, but has lost its browser
#   waiting    up, parked on Chrome's "Allow remote debugging?" popup (its log
#              ends in "handshake-wait", as the harness itself checks)
#   starting   up, but not answering yet (starting, connecting, or busy)
#   dead       only its files are left
# It asks each daemon over its own socket ("ping" and "connection_status", the
# requests the harness's own tools send), so it never starts a daemon or Chrome.
# It assumes the harness's default folders (BH_HOME or XDG_CONFIG_HOME aside).
#
# `daemons.sh stop <name> <pid> <started> <alive|dead>` stops the daemon a row
# showed, after checking it is still that one: a live daemon with the same pid
# goes through `browser-harness --reload`; a dead one's .pid and .sock are
# deleted. `daemons.sh kill <pid> <started>` sends SIGTERM to a process with no
# files, if that pid is still a harness daemon that started at the same second.
# Otherwise both refuse, with one line on stderr and exit 1.
#
# Runs with the harness's own Python, from the shebang of `browser-harness`.
# Exits 3 when browser-harness isn't installed.
bh=$(command -v browser-harness) || exit 3
py=$(head -n 1 "$bh" | sed -n 's/^#![[:space:]]*//p')
case "${py##*/}" in python*) [ -x "$py" ] || py=python3 ;; *) py=python3 ;; esac
BH_BIN=$bh exec "$py" - "$@" <<'PY'
import fcntl, json, os, re, signal, socket, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

home = os.environ.get("BH_HOME") or os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "browser-harness")
runtime = Path(home).expanduser() / "runtime"
logs = Path(home).expanduser() / "tmp"

# One request on a daemon's socket: its JSON answer, or None when nothing answers.
def ask(name, meta):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
            s.settimeout(1.5)
            s.connect(str(runtime / f"bu-{name}.sock"))
            s.sendall((json.dumps({"meta": meta}) + "\n").encode())
            data = b""
            while not data.endswith(b"\n"):
                chunk = s.recv(1 << 16)
                if not chunk:
                    break
                data += chunk
        answer = json.loads(data)
        return answer if isinstance(answer, dict) else None
    except (OSError, ValueError):
        return None

# A real pong, as the harness checks it: {"pong": true, "pid": <positive int>}.
def ping(name):
    answer = ask(name, "ping")
    ok = answer and answer.get("pong") is True and type(answer.get("pid")) is int and answer["pid"] > 0
    return answer if ok else None

# The pid file holds {"pid": …, "started": …}, or a bare pid from older versions.
def pid_file(name):
    try:
        raw = (runtime / f"bu-{name}.pid").read_text()
        try:
            return int(json.loads(raw)["pid"])
        except (ValueError, TypeError, KeyError):
            return int(raw.split()[0])
    except (OSError, ValueError, IndexError):
        return None

# The last line of a daemon's log, or "".
def log_tail(name):
    try:
        return (logs / f"bu-{name}.log").read_text(errors="replace").strip().splitlines()[-1]
    except (OSError, IndexError):
        return ""

# Your daemon processes (or just `pid`), by pid, with when each started. The
# harness starts them as [sys.executable, "-m", "browser_harness.daemon"], so the
# command is a python (whose path may have spaces) and then those two words.
def procs(pid=None):
    who = ["-p", str(pid)] if pid else ["-x", "-U", str(os.getuid())]
    ps = subprocess.run(["ps", *who, "-o", "pid=,lstart=,command="], capture_output=True, text=True, env={**os.environ, "LC_ALL": "C"})
    tail, found = " -m browser_harness.daemon", {}
    for line in ps.stdout.splitlines():
        f = line.split(None, 6)  # pid, the five words of lstart, the command
        if len(f) == 7 and f[6].endswith(tail) and os.path.basename(f[6][:-len(tail)]).lower().startswith("python"):
            found[int(f[0])] = int(time.mktime(time.strptime(" ".join(f[1:6]), "%a %b %d %H:%M:%S %Y")))
    return found

# The Herdr terminal each of these processes was started from, by pid.
def terminals(pids):
    found = {}
    for pid in pids:
        try:  # Linux
            env = Path(f"/proc/{pid}/environ").read_bytes().decode(errors="replace").replace("\0", " ")
        except OSError:  # macOS: ps prints the environment after the command
            env = subprocess.run(["ps", "-E", "-ww", "-p", str(pid), "-o", "command="], capture_output=True, text=True).stdout
        m = re.search(r"(?:^| )HC_TERMINAL_ID=(\S+)", env)
        if m:
            found[pid] = m.group(1)
    return found

def daemon(name, running):
    pong = ping(name) if (runtime / f"bu-{name}.sock").exists() else None
    status = ask(name, "connection_status") if pong else None
    pid = pong["pid"] if pong else pid_file(name)
    page = (status or {}).get("page") or {}
    if pong:
        state = "starting" if status is None else "stale" if "error" in status else "connected"
    elif pid in running:
        state = "waiting" if log_tail(name).startswith("handshake-wait") else "starting"
    else:
        state = "dead"
    return {
        "name": name, "pid": pid, "alive": state != "dead", "started": running.get(pid),
        "kind": (pong or {}).get("browser_kind"), "connected": state == "connected", "state": state,
        "title": page.get("title"), "url": page.get("url"),
    }

NAME = re.compile(r"\A[A-Za-z0-9_-]{1,64}\Z")  # the names the harness accepts

def refuse(why):
    print(why, file=sys.stderr)
    sys.exit(1)

def kill(pid, started):
    pid = int(pid) if pid.isdigit() else None
    if not pid or not started.isdigit() or procs(pid).get(pid) != int(started):
        refuse(f"pid {pid} is no longer that daemon; refresh")
    os.kill(pid, signal.SIGTERM)

def stop(name, pid, started, was):
    if not NAME.match(name):
        refuse(f"not a daemon name: {name!r}")
    pid = int(pid) if pid.isdigit() else None
    started = int(started) if started.isdigit() else None
    now = daemon(name, procs())
    if was == "dead":
        if now["state"] != "dead":
            refuse(f"{name} is running again; refresh")
        # Hold its spawn lock while deleting, so a daemon starting under this name keeps its files.
        lock = runtime / f"bu-{name}.spawnlock"
        fd = os.open(lock, os.O_RDWR) if lock.exists() else None
        try:
            if fd is not None:
                try:
                    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except OSError:
                    refuse(f"{name} is being started; refresh")
            for suffix in (".pid", ".sock"):
                (runtime / f"bu-{name}{suffix}").unlink(missing_ok=True)
        finally:
            if fd is not None:
                os.close(fd)
        return
    if not now["alive"] or now["pid"] != pid or (started and now["started"] not in (None, started)):
        refuse(f"{name} is no longer the daemon shown (now pid {now['pid']}); refresh")
    r = subprocess.run([os.environ["BH_BIN"], "--reload"], env={**os.environ, "BU_NAME": name}, capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        refuse((r.stderr.strip().splitlines() or ["--reload failed"])[-1])

args = sys.argv[2:] + [""] * 4
if sys.argv[1:2] == ["stop"]:
    stop(*args[:4])
    sys.exit(0)
if sys.argv[1:2] == ["kill"]:
    kill(*args[:2])
    sys.exit(0)

running = procs()
names = sorted({n for p in runtime.glob("bu-*") if p.suffix in (".sock", ".pid") and NAME.match(n := p.name[3:-len(p.suffix)])})
with ThreadPoolExecutor(8) as pool:
    daemons = list(pool.map(lambda n: daemon(n, running), names))
known = {d["pid"] for d in daemons}
daemons += [{"name": None, "pid": pid, "alive": True, "started": at, "kind": None, "connected": False, "state": "starting", "title": None, "url": None}
            for pid, at in sorted(running.items()) if pid not in known]
started_from = terminals([d["pid"] for d in daemons if d["alive"] and d["pid"]])
for d in daemons:
    d["terminal"] = started_from.get(d["pid"])
print(json.dumps(daemons))
PY
