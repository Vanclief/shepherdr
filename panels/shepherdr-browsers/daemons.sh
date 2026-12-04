#!/bin/sh
# Prints the browser-harness daemons on this computer as one JSON array: every
# name with a socket or pid file in the harness's runtime folder, plus any
# daemon process left with neither. Each one is
#   { "name", "pid", "alive", "started", "kind", "connected", "waiting", "title", "url" }
# with `started` in Unix seconds, and `name` null for a process with no files.
# `waiting`: up, but parked on Chrome's "Allow remote debugging?" popup (its log
# ends in "handshake-wait", as the harness itself checks), so it has no socket yet.
# It asks each daemon over its own socket ("ping" and "connection_status", the
# requests the harness's own tools send), so it never starts a daemon or Chrome.
# Runs with the harness's own Python, from the shebang of `browser-harness`.
# Exits 3 when browser-harness isn't installed.
bh=$(command -v browser-harness) || exit 3
py=$(head -n 1 "$bh" | sed 's/^#! *//')
[ -x "$py" ] || py=python3
exec "$py" - <<'PY'
import json, os, socket, subprocess, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

home = os.environ.get("BH_HOME") or os.path.join(os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config"), "browser-harness")
runtime = Path(home).expanduser() / "runtime"
logs = Path(os.environ.get("BH_TMP_DIR") or Path(home) / "tmp").expanduser()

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

# Every daemon process (`<python> -m browser_harness.daemon`), by pid, with when it started.
procs = {}
ps = subprocess.run(["ps", "-axo", "pid=,lstart=,command="], capture_output=True, text=True, env={**os.environ, "LC_ALL": "C"})
for line in ps.stdout.splitlines():
    f = line.split()
    if f[7:9] == ["-m", "browser_harness.daemon"]:
        procs[int(f[0])] = int(time.mktime(time.strptime(" ".join(f[1:6]), "%a %b %d %H:%M:%S %Y")))

def daemon(name):
    ping = ask(name, "ping") if (runtime / f"bu-{name}.sock").exists() else None
    status = ask(name, "connection_status") if ping else None
    pid = (ping or {}).get("pid") or pid_file(name)
    page = (status or {}).get("page") or {}
    alive = bool(ping) or pid in procs
    return {
        "name": name, "pid": pid, "alive": alive, "started": procs.get(pid),
        "kind": (ping or {}).get("browser_kind"), "connected": status is not None and "error" not in status,
        "waiting": alive and not ping and log_tail(name).startswith("handshake-wait"),
        "title": page.get("title"), "url": page.get("url"),
    }

names = sorted({p.name[3:].rsplit(".", 1)[0] for p in runtime.glob("bu-*") if p.suffix in (".sock", ".pid")})
with ThreadPoolExecutor(8) as pool:
    daemons = list(pool.map(daemon, names))
known = {d["pid"] for d in daemons}
daemons += [{"name": None, "pid": pid, "alive": True, "started": at, "kind": None, "connected": False, "waiting": False, "title": None, "url": None}
            for pid, at in sorted(procs.items()) if pid not in known]
print(json.dumps(daemons))
PY
