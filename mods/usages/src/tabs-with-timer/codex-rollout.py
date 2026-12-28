"""Print only the latest root Codex turn event per foreground PID."""

from contextlib import ExitStack
import json
import os
import re
import stat
import subprocess
import sys

HEAD_LIMIT = 64 * 1024
CHUNK_SIZE = 128 * 1024
TAIL_LIMIT = 8 * 1024 * 1024
EVENTS = {"task_started", "task_complete", "turn_aborted"}
EVENT_TOKEN = re.compile(rb'"type"\s*:\s*"(?:task_started|task_complete|turn_aborted)"')
TURN_ID = re.compile(r"[0-9a-fA-F-]{36}")
TIMESTAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z")


def record(line):
    try:
        row = json.loads(line)
    except (ValueError, RecursionError):
        return {}
    if isinstance(row, dict) and isinstance(row.get("payload"), dict):
        return row
    return {}


def reverse_lines(rollout, end):
    lower = max(0, end - TAIL_LIMIT)
    fragments = []
    complete = False
    while end > lower:
        start = max(lower, end - CHUNK_SIZE)
        rollout.seek(start)
        lines = rollout.read(end - start).split(b"\n")
        end = start
        if len(lines) == 1:
            fragments.append(lines[0])
            continue
        # Skip a partial append at EOF. The first line of this chunk can
        # continue into the next chunk we read.
        if complete:
            yield lines[-1] + b"".join(reversed(fragments))
        yield from reversed(lines[1:-1])
        fragments = [lines[0]]
        complete = True
    if lower == 0 and complete:
        yield b"".join(reversed(fragments))


def latest_event(rollout, size):
    for line in reverse_lines(rollout, size):
        if b'"event_msg"' not in line or not EVENT_TOKEN.search(line):
            continue
        row = record(line)
        if row.get("type") != "event_msg":
            continue
        payload = row["payload"]
        kind = payload.get("type")
        turn = payload.get("turn_id")
        if not isinstance(kind, str) or kind not in EVENTS:
            continue
        if not isinstance(turn, str) or not TURN_ID.fullmatch(turn):
            continue
        if payload.get("root_turn_id", turn) != turn:
            continue
        timestamp = row.get("timestamp")
        if not isinstance(timestamp, str) or not TIMESTAMP.fullmatch(timestamp):
            return None
        event = {"type": kind, "turn_id": turn, "timestamp": timestamp}
        duration = payload.get("duration_ms")
        if kind == "task_complete" and type(duration) is int and 0 <= duration < 2**53:
            event["duration_ms"] = duration
        return event
    return None


def cli_event(candidates):
    with ExitStack() as opened:
        selected = None
        for path in candidates:
            rollout = opened.enter_context(open(path, "rb"))
            info = os.fstat(rollout.fileno())
            if not stat.S_ISREG(info.st_mode):
                continue
            header = record(rollout.readline(HEAD_LIMIT))
            if header.get("type") != "session_meta" or header["payload"].get("source") != "cli":
                continue
            if selected:
                return None
            selected = (rollout, info.st_size)
        if selected:
            return latest_event(*selected)
    return None


def open_rollouts(pids):
    result = subprocess.run(
        ["/usr/sbin/lsof", "-nP", "-a", "-p", ",".join(pids), "-Fn"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=0.7, check=False,
    )
    paths = {pid: set() for pid in pids}
    pid = None
    for field in os.fsdecode(result.stdout).split("\n"):
        if field.startswith("p"):
            pid = field[1:]
        elif pid in paths and field.startswith("n/"):
            path = field[1:]
            name = os.path.basename(path)
            if name.startswith("rollout-") and name.endswith(".jsonl"):
                paths[pid].add(path)
    return paths


def main():
    pids = list(dict.fromkeys(p for p in sys.argv[1:] if re.fullmatch(r"[1-9][0-9]{0,9}", p)))
    events = {}
    if pids:
        try:
            paths = open_rollouts(pids)
        except (OSError, subprocess.TimeoutExpired):
            paths = {}
        for pid, candidates in paths.items():
            try:
                event = cli_event(candidates)
            except OSError:
                continue
            if event:
                events[pid] = event
    print(json.dumps(events, separators=(",", ":")))


if __name__ == "__main__":
    main()
