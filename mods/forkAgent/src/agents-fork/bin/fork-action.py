#!/usr/bin/env python3
"""Agents 메뉴의 fork 동작: fork-action.py start|report|stop <address> (표준 라이브러리만)."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import unicodedata

MOD = "agents-fork"
MOD_DIR = Path(os.path.abspath(__file__)).parent.parent
PERMISSIONS = {"acceptEdits", "auto", "bypassPermissions", "manual", "default", "dontAsk", "plan"}
EFFORTS = {"low", "medium", "high", "xhigh", "max"}
REPORT_REQUEST = "지금까지의 결과를 요약해 메인에 보고하라. 사용자가 메인에 보고 메뉴로 명시적으로 요청했다."


class Refused(Exception):
    pass


def call_hc(*args):
    result = subprocess.run(["hc", *args], capture_output=True, text=True)
    if result.returncode != 0:
        raise Refused(result.stderr.strip() or result.stdout.strip() or f"hc {args[0]} 실패")
    return result.stdout


def get_terminal(address):
    return json.loads(call_hc("get", address, "--json"))


def fork_reason(terminal):
    labels = terminal.get("labels") or {}
    status = terminal.get("status") or {}
    state = status.get("state")
    if terminal.get("state") != "live":
        return "종료된 터미널"
    if labels.get("fork.parent") or status.get("app") != "claude-code":
        return "Claude Code 세션에서만 가능"
    if state == "working":
        return "작업 중"
    if state == "blocked":
        return "사용자 입력 대기 중"
    if state not in ("idle", "done"):
        return "Claude 상태 확인 중"
    if not labels.get("claude.session"):
        return "세션 정보 없음 · Claude 재시작 필요"
    if not labels.get("claude.model"):
        return "모델 확인 중 · 응답 후 사용 가능"
    if labels.get("claude.perm") not in PERMISSIONS:
        return "권한 확인 중 · 첫 응답 후 사용 가능"
    if not re.fullmatch(r"[1-9][0-9]*", labels.get("claude.pid") or "") or not labels.get("claude.started"):
        return "Claude 프로세스 확인 불가"
    return None


def checked_parent(address):
    parent = get_terminal(address)
    reason = fork_reason(parent)
    if reason:
        raise Refused(reason)
    foreground = parent.get("foreground") or {}
    if int(parent["labels"]["claude.pid"]) != foreground.get("pid"):
        raise Refused("기록된 Claude 프로세스가 현재 전경 프로세스와 다릅니다.")
    if not (foreground.get("cwd") or parent.get("cwd")):
        raise Refused("Claude 작업 폴더 확인 불가")
    return parent


def next_name(address, listed):
    prefix = f"fork-{address}-"
    numbers = [0]
    for terminal in listed:
        name = terminal.get("name") or ""
        suffix = name[len(prefix):]
        if name.startswith(prefix) and re.fullmatch(r"[0-9]{1,15}", suffix):
            numbers.append(int(suffix))
    return f"{prefix}{max(numbers) + 1}"


def collapse(title):
    """제어·서식 문자(Cc, Cf)의 연속을 공백 하나로 바꾸고 앞뒤 공백을 뗀다."""
    out, gap = [], False
    for char in title:
        if unicodedata.category(char) in ("Cc", "Cf"):
            gap = True
            continue
        if gap:
            out.append(" ")
            gap = False
        out.append(char)
    if gap:
        out.append(" ")
    return "".join(out).strip()


def fork(address):
    checked_parent(address)
    try:
        template = (MOD_DIR / "first-message.md").read_text(encoding="utf-8")
    except FileNotFoundError:
        template = ""
    if not template.strip():
        raise Refused("첫 메시지 파일이 비어 있거나 없습니다.")
    head, slash, local = address.rpartition("/")
    machine = head if slash else None
    listed = json.loads(call_hc("ls", "--all", "--json"))["terminals"]
    name = next_name(local, [t for t in listed
                             if (t["address"].startswith(f"{machine}/") if machine else "/" not in t["address"])])

    # 마지막 상태 확인 뒤에는 바로 hc run 한다.
    parent = checked_parent(address)
    labels = parent["labels"]
    title = collapse(parent.get("title") or "")
    display_name = f"fork: {title[:64] or local}"
    first_message = re.sub(r"\{\{(PARENT|NAME)\}\}",
                           lambda m: local if m[1] == "PARENT" else display_name, template.rstrip())
    effort = labels.get("claude.effort")
    perm = "manual" if labels["claude.perm"] == "default" else labels["claude.perm"]
    launcher = (["/bin/sh", "-c", 'exec "$HOME/.config/herdr-app/mods/agents-fork/bin/fork-launch.sh" "$@"', MOD]
                if machine else [str(MOD_DIR / "bin/fork-launch.sh")])
    call_hc(
        "run", "--bg", "--json", "--no-notify",
        "--parent", address, "--cwd", (parent.get("foreground") or {}).get("cwd") or parent["cwd"],
        *(["--on", machine] if machine else []),
        "--name", name, "--label", f"fork.parent={local}", "--label", f"fork.name={display_name}",
        "--", *launcher, labels["claude.pid"], labels["claude.started"],
        "claude", "--resume", labels["claude.session"], "--fork-session", "-n", display_name,
        "--model", labels["claude.model"], *(["--effort", effort] if effort in EFFORTS else []),
        "--permission-mode", perm, "--", first_message,
    )


def act_on_fork(address, action):
    fork_terminal = get_terminal(address)
    if fork_terminal.get("state") != "live" or not (fork_terminal.get("labels") or {}).get("fork.parent"):
        raise Refused("fork 터미널이 이미 종료되었습니다.")
    if action == "report":
        if (fork_terminal.get("status") or {}).get("state") == "working":
            raise Refused("fork가 작업 중입니다.")
        call_hc("send", address, "--", REPORT_REQUEST)
    else:
        call_hc("kill", address)
        call_hc("rm", address)


def main(argv):
    if len(argv) != 2 or argv[0] not in ("start", "report", "stop"):
        print("Usage: fork-action.py start|report|stop <address>", file=sys.stderr)
        return 2
    action, address = argv
    try:
        fork(address) if action == "start" else act_on_fork(address, action)
    except Exception as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
