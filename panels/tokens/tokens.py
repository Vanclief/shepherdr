#!/usr/bin/env python3
"""Tokens used by Claude Code, Codex and Antigravity on this computer, from
their own logs, printed as JSON per tool: today, 7 days, 30 days, all time,
and the last 14 days, each split into input, cache reads and output.

Each log file's totals per day are kept in ~/.cache/herdr-tokens.json and
read again only when the file changes, so after the first run it's quick.
"""
import glob, json, os, sys
from datetime import date, datetime, timedelta

HOME = os.path.expanduser("~")
CACHE = os.path.join(HOME, ".cache", "herdr-tokens.json")


def day(stamp):
    """The local date of an ISO timestamp ('2026-11-29T15:11:29.957Z')."""
    try:
        return datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone().date().isoformat()
    except (AttributeError, ValueError):
        return None


def add(days, d, fresh, cached, out):
    if not d:
        return
    row = days.setdefault(d, [0, 0, 0])
    row[0] += fresh
    row[1] += cached
    row[2] += out


def claude(path):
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
            seen[m.get("id") or e.get("uuid")] = (
                day(e.get("timestamp")),
                (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0),
                u.get("cache_read_input_tokens") or 0,
                u.get("output_tokens") or 0,
            )
    days = {}
    for row in seen.values():
        add(days, *row)
    return days


def codex(path):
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
            add(days, day(e.get("timestamp")), *(max(0, a - b) for a, b in zip(now, last)))
            last = now
    return days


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
            add(days, day(e.get("created_at")), e.get("input_tokens") or 0, e.get("cache_read_tokens") or 0, e.get("output_tokens") or 0)
    return days


def files():
    """(tool, reader, path) for every log, each folder once (accounts share theirs through links)."""
    seen = set()

    def walk(tool, reader, roots, pattern):
        for root in roots:
            real = os.path.realpath(root)
            if real in seen or not os.path.isdir(real):
                continue
            seen.add(real)
            for path in glob.glob(os.path.join(real, pattern), recursive=True):
                yield tool, reader, path

    yield from walk("claude", claude, [f"{HOME}/.claude/projects", *glob.glob(f"{HOME}/.claude-*/projects")], "**/*.jsonl")
    yield from walk("codex", codex, [f"{HOME}/.codex/sessions", *glob.glob(f"{HOME}/.codex-*/sessions")], "**/*.jsonl")
    yield from walk("antigravity", antigravity, [f"{HOME}/.gemini/antigravity-cli/brain"], "*/.system_generated/logs/transcript.jsonl")


def main():
    try:
        with open(CACHE) as f:
            cache = json.load(f)
    except (OSError, ValueError):
        cache = {}

    fresh_cache, totals = {}, {"claude": {}, "codex": {}, "antigravity": {}}
    for tool, reader, path in files():
        try:
            st = os.stat(path)
        except OSError:
            continue
        stamp = [st.st_size, st.st_mtime]
        hit = cache.get(path)
        if hit and hit["stamp"] == stamp:
            days = hit["days"]
        else:
            try:
                days = reader(path)
            except OSError:
                continue
        fresh_cache[path] = {"stamp": stamp, "days": days}
        for d, row in days.items():
            add(totals[tool], d, *row)

    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    with open(CACHE + ".tmp", "w") as f:
        json.dump(fresh_cache, f)
    os.replace(CACHE + ".tmp", CACHE)

    today = date.today()
    last = [(today - timedelta(days=i)).isoformat() for i in range(30)]

    def total(days, keys):
        rows = [days[k] for k in keys if k in days]
        return [sum(r[i] for r in rows) for i in range(3)]

    out = {}
    for tool, days in totals.items():
        out[tool] = {
            "today": total(days, last[:1]),
            "week": total(days, last[:7]),
            "month": total(days, last),
            "all": total(days, days.keys()),
            "daily": [days.get(k, [0, 0, 0]) for k in reversed(last[:14])],
        }
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
