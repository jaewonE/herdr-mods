#!/bin/sh
# Keep Claude attached to the PTY while watching the parent Claude's lifetime.
export PATH="$HOME/.local/bin:$PATH"
exec python3 -c '
import os
import signal
import subprocess
import sys

parent_pid, expected_start, *command = sys.argv[1:]

def parent_alive():
    try:
        result = subprocess.run(
            ["ps", "-p", parent_pid, "-o", "lstart=", "-o", "state="],
            capture_output=True, text=True, timeout=0.5,
            env={**os.environ, "LC_ALL": "C"},
        )
        started, _, state = " ".join(result.stdout.split()).rpartition(" ")
        return result.returncode == 0 and started == expected_start and not state.startswith("Z")
    except (OSError, subprocess.SubprocessError):
        return False

def stop_child(child):
    if child.poll() is not None:
        return
    child.terminate()
    try:
        child.wait(timeout=2)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait()

def terminated(signum, _frame):
    raise SystemExit(128 + signum)

if not parent_pid.isdecimal() or int(parent_pid) <= 1 or not command or not parent_alive():
    sys.exit("fork: parent Claude process has changed or exited")

for signum in (signal.SIGHUP, signal.SIGTERM):
    signal.signal(signum, terminated)

child = subprocess.Popen(command)
try:
    # Ctrl-C should reach Claude through the foreground process group.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    while True:
        try:
            code = child.wait(timeout=2)
            sys.exit(code if code >= 0 else 128 - code)
        except subprocess.TimeoutExpired:
            if not parent_alive():
                break
finally:
    stop_child(child)
' "$@"
