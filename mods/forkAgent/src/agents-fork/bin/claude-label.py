import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time


def claude_process():
    pid = os.getppid()
    for _ in range(8):
        if pid <= 1:
            break
        result = subprocess.run(
            ["ps", "-p", str(pid), "-o", "ppid=", "-o", "lstart=", "-o", "comm="],
            capture_output=True, text=True, timeout=0.2,
            env={**os.environ, "LC_ALL": "C"},
        )
        fields = result.stdout.split(maxsplit=6)
        if len(fields) != 7:
            break
        ppid, *started, command = fields
        executable = Path(command.strip())
        if executable.name == "claude" or (
            executable.parent.name == "versions"
            and executable.parent.parent.name == "claude"
            and re.fullmatch(r"[0-9.]+", executable.name)
        ):
            return str(pid), " ".join(started)
        pid = int(ppid)
    return "", ""


def reverse_rows(path):
    # Read long transcripts backwards without loading the earlier conversation.
    with open(path, "rb") as transcript:
        offset = transcript.seek(0, os.SEEK_END)
        pending = b""
        while offset:
            size = min(offset, 65536)
            offset -= size
            transcript.seek(offset)
            lines = (transcript.read(size) + pending).split(b"\n")
            pending = lines.pop(0) if offset else b""
            for line in reversed(lines):
                if not (b'"assistant"' in line or b'"promptId"' in line):
                    continue
                try:
                    row = json.loads(line)
                except (ValueError, UnicodeError):
                    continue
                if isinstance(row, dict):
                    yield row


def transcript_model(path, session, prompt):
    if not path:
        return ""
    model = ""
    try:
        for row in reverse_rows(path):
            if row.get("isSidechain") or row.get("sessionId") not in (None, session):
                continue
            if not model and row.get("type") == "assistant":
                value = row.get("message", {}).get("model")
                if value and value != "<synthetic>":
                    model = value
                    if not prompt:
                        return model
            if prompt and row.get("type") == "user" and row.get("promptId"):
                return model if row["promptId"] == prompt else ""
    except OSError:
        pass
    return ""


def label(terminal, values):
    subprocess.run(
        ["hc", "label", terminal, *[f"claude.{key}={value}" for key, value in values.items()]],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=0.6,
        check=True,
    )


def refresh_model(terminal, path, session, prompt, pid):
    # Some turns flush the assistant row only after the synchronous Stop hook
    # returns. The menu stays disabled until this same turn's row is visible.
    for _ in range(12):
        time.sleep(0.12)
        model = transcript_model(path, session, prompt)
        if not model:
            continue
        result = subprocess.run(
            ["hc", "get", terminal, "--json"],
            capture_output=True, text=True, timeout=0.6, check=True,
        )
        labels = json.loads(result.stdout).get("labels") or {}
        expected = {"session": session, "prompt": prompt, "pid": pid}
        if all(labels.get(f"claude.{key}") == value for key, value in expected.items()):
            label(terminal, {"model": model})
        return


def record_hook(terminal):
    event = json.load(sys.stdin)
    session = event.get("session_id")
    pid, started = claude_process()
    if not session or not pid:
        return
    path = event.get("transcript_path") or ""
    prompt = (event.get("prompt_id") or "") if event.get("hook_event_name") == "Stop" else ""
    model = event.get("model") or transcript_model(path, session, prompt)
    effort = (event.get("effort") or {}).get("level") or os.environ.get("CLAUDE_EFFORT", "")
    if effort not in ("low", "medium", "high", "xhigh", "max"):
        effort = ""
    label(terminal, {
        "session": session,
        "model": model,
        "effort": effort,
        "perm": event.get("permission_mode") or "",
        "pid": pid,
        "started": started,
        "prompt": prompt,
    })
    if not model and prompt and path:
        subprocess.Popen(
            [sys.executable, __file__, "--refresh-model", terminal, path, session, prompt, pid],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            start_new_session=True,
        )


def time_limit(_signum, _frame):
    raise TimeoutError


if __name__ == "__main__":
    signal.signal(signal.SIGALRM, time_limit)
    signal.alarm(2)
    try:
        if sys.argv[1:] and sys.argv[1] == "--refresh-model":
            refresh_model(*sys.argv[2:])
        else:
            record_hook(os.environ["HC_TERMINAL_ID"])
    except (OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError):
        pass
