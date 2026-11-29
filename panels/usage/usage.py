#!/usr/bin/env python3
"""Tokens used per account by Claude Code, Codex and Antigravity on this
computer, from their own logs, printed as JSON:

  { "claude": { "<account dir, "" for the default>": summary }, "codex": {...}, "antigravity": {...} }

where a summary has today, week, month and all as [input, cache reads, output]
and daily, the last 14 days. Input includes cache writes.

Claude accounts share one conversations folder, so a reply counts for the
account whose prompt history (<dir>/history.jsonl) has the latest prompt of
its session before it; replies with none (claude -p runs) count for the
default account. Each log file's totals are kept in ~/.cache/herdr-usage.json
and read again only when the file changes.
"""
import bisect, glob, json, os, sys
from datetime import date, datetime, timedelta

HOME = os.path.expanduser("~")
CACHE = os.path.join(HOME, ".cache", "herdr-usage.json")


def when(stamp):
    """(local date, epoch ms) of an ISO timestamp ('2026-11-29T15:11:29.957Z')."""
    try:
        t = datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone()
        return t.date().isoformat(), t.timestamp() * 1000
    except (AttributeError, ValueError):
        return None, 0


def add(days, d, fresh, cached, out):
    if not d:
        return
    row = days.setdefault(d, [0, 0, 0])
    row[0] += fresh
    row[1] += cached
    row[2] += out


def prompts():
    """sessionId -> [(epoch ms, account dir)] sorted, from every account's prompt history."""
    sessions = {}
    for path in [f"{HOME}/.claude/history.jsonl", *glob.glob(f"{HOME}/.claude-*/history.jsonl")]:
        account = "" if path.startswith(f"{HOME}/.claude/") else os.path.dirname(path)
        try:
            with open(path, "rb") as f:
                for line in f:
                    try:
                        e = json.loads(line)
                        sessions.setdefault(e["sessionId"], []).append((e["timestamp"], account))
                    except (ValueError, KeyError, TypeError):
                        continue
        except OSError:
            continue
    for rows in sessions.values():
        rows.sort()
    return sessions


def claude_reader(sessions):
    def account(sid, ms):
        rows = sessions.get(sid)
        if not rows:
            return ""
        i = bisect.bisect_right(rows, (ms, "￿")) - 1
        return rows[max(i, 0)][1]

    def read(path):
        # A reply is written once per content block, each line with the same usage: keep one per message.
        seen = {}
        with open(path, "rb") as f:
            for line in f:
                if b'"usage"' not in line or b'"assistant"' not in line:
                    continue
                try:
                    e = json.loads(line)
                    m = e["message"]
                    u = m["usage"]
                except (ValueError, KeyError, TypeError):
                    continue
                d, ms = when(e.get("timestamp"))
                seen[m.get("id") or e.get("uuid")] = (
                    account(e.get("sessionId"), ms), d,
                    (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0),
                    u.get("cache_read_input_tokens") or 0,
                    u.get("output_tokens") or 0,
                )
        accounts = {}
        for acct, *row in seen.values():
            add(accounts.setdefault(acct, {}), *row)
        return accounts

    return read


def codex_reader(account):
    def read(path):
        # token_count events carry the session's running total; count what each one adds.
        days, last = {}, (0, 0, 0)
        with open(path, "rb") as f:
            for line in f:
                if b'"token_count"' not in line:
                    continue
                try:
                    e = json.loads(line)
                    u = e["payload"]["info"]["total_token_usage"]
                except (ValueError, KeyError, TypeError):
                    continue
                cached = u.get("cached_input_tokens") or 0
                now = ((u.get("input_tokens") or 0) - cached, cached, u.get("output_tokens") or 0)
                if now == last:
                    continue
                add(days, when(e.get("timestamp"))[0], *(max(0, a - b) for a, b in zip(now, last)))
                last = now
        return {account: days}

    return read


def antigravity(path):
    days = {}
    with open(path, "rb") as f:
        for line in f:
            if b'"output_tokens"' not in line:
                continue
            try:
                e = json.loads(line)
            except ValueError:
                continue
            add(days, when(e.get("created_at"))[0], e.get("input_tokens") or 0, e.get("cache_read_tokens") or 0, e.get("output_tokens") or 0)
    return {"": days}


def files():
    """(tool, reader, path) for every log, each folder once (accounts share theirs through links)."""
    seen = set()

    def walk(tool, reader, root, pattern):
        real = os.path.realpath(root)
        if real in seen or not os.path.isdir(real):
            return
        seen.add(real)
        for path in glob.glob(os.path.join(real, pattern), recursive=True):
            yield tool, reader, path

    claude = claude_reader(prompts())
    for root in [f"{HOME}/.claude/projects", *glob.glob(f"{HOME}/.claude-*/projects")]:
        yield from walk("claude", claude, root, "**/*.jsonl")
    for home in [f"{HOME}/.codex", *glob.glob(f"{HOME}/.codex-*")]:
        yield from walk("codex", codex_reader("" if home == f"{HOME}/.codex" else home), f"{home}/sessions", "**/*.jsonl")
    yield from walk("antigravity", antigravity, f"{HOME}/.gemini/antigravity-cli/brain", "*/.system_generated/logs/transcript.jsonl")


def main():
    try:
        with open(CACHE) as f:
            cache = json.load(f)
    except (OSError, ValueError):
        cache = {}

    kept, totals = {}, {"claude": {}, "codex": {}, "antigravity": {}}
    for tool, reader, path in files():
        try:
            st = os.stat(path)
        except OSError:
            continue
        stamp = [st.st_size, st.st_mtime]
        hit = cache.get(path)
        if hit and hit["stamp"] == stamp:
            accounts = hit["accounts"]
        else:
            try:
                accounts = reader(path)
            except OSError:
                continue
        kept[path] = {"stamp": stamp, "accounts": accounts}
        for acct, days in accounts.items():
            for d, row in days.items():
                add(totals[tool].setdefault(acct, {}), d, *row)

    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    with open(CACHE + ".tmp", "w") as f:
        json.dump(kept, f)
    os.replace(CACHE + ".tmp", CACHE)

    today = date.today()
    last = [(today - timedelta(days=i)).isoformat() for i in range(30)]

    def total(days, keys):
        rows = [days[k] for k in keys if k in days]
        return [sum(r[i] for r in rows) for i in range(3)]

    out = {}
    for tool, accounts in totals.items():
        out[tool] = {acct: {
            "today": total(days, last[:1]),
            "week": total(days, last[:7]),
            "month": total(days, last),
            "all": total(days, days.keys()),
            "daily": [days.get(k, [0, 0, 0]) for k in reversed(last[:14])],
        } for acct, days in accounts.items()}
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
