#!/usr/bin/env python3
"""resume 스케줄러. 항목이 있는 동안만 떠 있는 한 프로세스.

`hc events`, 신호, 다음 마감 중 하나를 select로 기다린다.
"""
import json
import os
import queue
import select
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True

import resume_common as rc

# select의 시간은 잠자기 동안 흐르지 않으므로, 마감(벽시계)을 적어도 이 간격으로 다시 잰다.
MAX_SLEEP = 30
USAGE_TIMEOUT = 90
RELEVANT_EVENTS = {"foreground", "status", "labels", "finished", "removed"}


def usage_script():
    home = os.environ.get("HERDR_APP_HOME") or str(Path.home() / ".config/herdr-app")
    return os.environ.get("HERDR_RESUME_USAGE") or os.path.join(home, "mods/usages/usage.py")


def query_usage(provider):
    """(rows, None) 또는 (None, 사유)."""
    script = usage_script()
    if not os.path.isfile(script):
        return None, "usages mod의 usage.py가 없습니다"
    python = "/usr/bin/python3" if os.path.exists("/usr/bin/python3") else sys.executable
    try:
        result = subprocess.run([python, "-B", script, provider], capture_output=True, text=True,
                                timeout=USAGE_TIMEOUT)
        data = json.loads(result.stdout)
        if data.get("ok") and isinstance(data.get("rows"), list):
            return data["rows"], None
        return None, str(data.get("error") or "조회 실패")
    except subprocess.TimeoutExpired:
        return None, "시간 초과"
    except (OSError, ValueError, AttributeError) as error:
        return None, str(error)


def notify(body):
    rc.log("알림: " + body)
    command = os.environ.get("HERDR_RESUME_NOTIFY")
    argv = [command] if command else [
        "/usr/bin/osascript", "-e", "on run argv",
        "-e", "display notification (item 1 of argv) with title \"Herdr resume\"",
        "-e", "end run"]
    try:
        subprocess.run(argv + [body], capture_output=True, timeout=10)
    except (OSError, subprocess.SubprocessError) as error:
        rc.log("알림 실패: %s" % error)


def describe(terminal, address):
    where = ((terminal or {}).get("labels") or {}).get("where")
    return "%s (%s)" % (address, where) if where else address


class Scheduler:
    def __init__(self, lock_fd):
        self.lock_fd = lock_fd
        self.wake_read, self.wake_write = os.pipe()
        os.set_blocking(self.wake_read, False)
        os.set_blocking(self.wake_write, False)
        self.events = None
        self.buffer = b""
        self.events_retry_at = 0
        self.events_delay = 1
        self.checked = set()   # 터미널과 한 번 맞춰 본 항목의 token
        self.querying = set()  # 사용량을 조회 중인 provider
        self.results = queue.Queue()
        self.retry_at = {}     # hc가 안 되어 미룬 마감: token -> epoch

    # --- 항목 ---

    def drop(self, entries, address, why):
        """state_lock 안에서: 항목과 라벨을 함께 지운다."""
        entries.pop(address, None)
        rc.save_state(entries)
        rc.clear_labels(address)
        rc.log("%s: resume 해제 (%s)" % (address, why))

    def verify(self, entries, address):
        try:
            why = rc.mismatch(rc.get_terminal(address), entries[address])
        except rc.HcError as error:
            if not error.not_found:
                rc.log("%s 확인 실패: %s" % (address, error))
                return
            why = "터미널이 없음"
        if why:
            self.drop(entries, address, why)

    def reconcile(self):
        """상태 파일과 라벨을 터미널의 지금 상태에 맞춘다."""
        with rc.state_lock():
            entries = rc.load_state()
            for address in list(entries):
                self.verify(entries, address)
            try:
                labeled = rc.hc_json("ls", "--label", "resume.on=1").get("terminals", [])
            except rc.HcError as error:
                rc.log("라벨 목록 실패: %s" % error)
                return
            for terminal in labeled:
                address = terminal.get("address")
                if address and "/" not in address and address not in entries:
                    rc.clear_labels(address)
                    rc.log("%s: 상태 파일에 없는 라벨 제거" % address)

    def apply_usage(self):
        while not self.results.empty():
            provider, rows, error = self.results.get()
            self.querying.discard(provider)
            messages = []
            with rc.state_lock():
                entries = rc.load_state()
                pending = [e for e in entries.values() if e["provider"] == provider and e["due_epoch"] is None]
                now = time.time()
                for entry in pending:
                    address = entry["address"]
                    due, reason = None, "사용량을 확인하지 못해 resume를 껐습니다: %s" % error
                    if rows is not None:
                        due, reason = rc.compute_due(provider, rows, now)
                    if due is None:
                        self.drop(entries, address, reason)
                        messages.append("%s: %s" % (address, reason))
                        continue
                    entry["due_epoch"] = due
                    rc.save_state(entries)
                    try:
                        rc.set_labels(address, entry["pid"], "%s 재개 예정" % rc.format_when(due))
                    except rc.HcError as hc_error:
                        rc.log("%s 라벨 설정 실패: %s" % (address, hc_error))
                    rc.log("%s: %s 재개 예정" % (address, rc.format_when(due)))
            for message in messages:
                notify(message)

    def start_query(self, provider):
        self.querying.add(provider)

        def work():
            rows, error = query_usage(provider)
            self.results.put((provider, rows, error))
            try:
                os.write(self.wake_write, b"u")
            except OSError:
                pass

        threading.Thread(target=work, daemon=True).start()

    def fire(self, address, token):
        """마감: 항목을 지우고(자동 OFF), 조건이 맞으면 보낸다."""
        with rc.state_lock():
            entries = rc.load_state()
            entry = entries.get(address)
            if not entry or entry["token"] != token:
                return
            try:
                terminal = rc.get_terminal(address)
            except rc.HcError as error:
                if error.not_found:
                    self.drop(entries, address, "터미널이 없음")
                else:
                    rc.log("%s 마감 확인 실패, 30초 뒤 다시: %s" % (address, error))
                    self.retry_at[token] = time.time() + MAX_SLEEP
                return
            why = rc.mismatch(terminal, entry)
            status = (terminal.get("status") or {}).get("state")
            if not why and status not in rc.SEND_STATUSES:
                why = "상태가 %s" % (status or "없음")
            self.drop(entries, address, "마감")
        name = describe(terminal, address)
        if why:
            notify("%s: '%s'를 보내지 않았습니다 (%s)" % (name, rc.SEND_TEXT, why))
            return
        try:
            # 사람이 입력 중이면 hc가 최대 60초 기다린다.
            rc.hc("send", address, rc.SEND_TEXT, timeout=90)
        except rc.HcError as error:
            notify("%s: '%s' 전송 실패: %s" % (name, rc.SEND_TEXT, error))
            return
        notify("%s: '%s'를 보냈습니다" % (name, rc.SEND_TEXT))

    # --- hc events ---

    def start_events(self):
        self.buffer = b""
        try:
            self.events = subprocess.Popen(
                [rc.hc_path(), "events", "--label", "resume.on=1", "--json"],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError as error:
            rc.log("hc events 실행 실패: %s" % error)
            self.events_failed()

    def events_failed(self):
        self.events = None
        self.events_retry_at = time.time() + self.events_delay
        self.events_delay = min(self.events_delay * 2, 60)

    def stop_events(self):
        if self.events:
            self.events.kill()
            self.events.wait()
            self.events = None

    def read_events(self):
        chunk = os.read(self.events.stdout.fileno(), 65536)
        if not chunk:
            rc.log("hc events가 끝나 다시 연결합니다")
            self.events.wait()
            self.events_failed()
            return
        *lines, self.buffer = (self.buffer + chunk).split(b"\n")
        addresses, snapshot = set(), False
        for line in lines:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if "method" not in message:
                # 첫 줄은 지금 붙어 있는 터미널 목록: 구독 전에 놓친 변화를 맞춘다.
                snapshot = True
                self.events_delay = 1
                continue
            event = message.get("params") or {}
            if event.get("type") in RELEVANT_EVENTS:
                addresses.add(event.get("terminal"))
        if snapshot:
            self.reconcile()
        elif addresses:
            with rc.state_lock():
                entries = rc.load_state()
                for address in addresses & set(entries):
                    self.verify(entries, address)

    # --- 루프 ---

    def finish_if_empty(self):
        with rc.state_lock():
            if rc.load_state():
                return False
            self.stop_events()
            try:
                rc.PID_FILE.unlink()
            except FileNotFoundError:
                pass
            # state_lock을 쥔 채 먼저 푼다: 다음 resumectl은 새 스케줄러를 띄운다.
            os.close(self.lock_fd)
            rc.log("남은 항목이 없어 스케줄러 종료")
            return True

    def step(self):
        """할 일을 처리하고 다음 일까지의 초를 돌려준다. 끝낼 때는 None."""
        if self.events is None and time.time() >= self.events_retry_at:
            self.start_events()
        self.apply_usage()
        with rc.state_lock():
            entries = rc.load_state()
            for address, entry in list(entries.items()):
                if entry["token"] not in self.checked:
                    self.checked.add(entry["token"])
                    self.verify(entries, address)
        now = time.time()
        wait = MAX_SLEEP
        for entry in list(entries.values()):
            if entry["due_epoch"] is None:
                if entry["provider"] not in self.querying:
                    self.start_query(entry["provider"])
                continue
            due = max(entry["due_epoch"], self.retry_at.get(entry["token"], 0))
            if due <= now:
                self.fire(entry["address"], entry["token"])
                wait = 0
            else:
                wait = min(wait, due - now)
        if self.finish_if_empty():
            return None
        if self.events is None:
            wait = min(wait, max(0, self.events_retry_at - time.time()))
        return wait

    def run(self):
        signal.signal(signal.SIGUSR1, lambda *_: None)
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        signal.set_wakeup_fd(self.wake_write, warn_on_full_buffer=False)
        rc.PID_FILE.write_text(str(os.getpid()))
        rc.log("스케줄러 시작 pid=%d" % os.getpid())
        try:
            self.start_events()
            self.reconcile()
            while True:
                wait = self.step()
                if wait is None:
                    return
                streams = [self.wake_read]
                if self.events:
                    streams.append(self.events.stdout.fileno())
                ready, _, _ = select.select(streams, [], [], wait)
                if self.wake_read in ready:
                    try:
                        while os.read(self.wake_read, 512):
                            pass
                    except BlockingIOError:
                        pass
                if self.events and self.events.stdout.fileno() in ready:
                    self.read_events()
        finally:
            self.stop_events()


def main():
    inherited = os.environ.pop("HERDR_RESUME_LOCK_FD", None)
    lock_fd = int(inherited) if inherited else rc.try_daemon_lock()
    if lock_fd is None:
        return
    os.set_inheritable(lock_fd, False)
    Scheduler(lock_fd).run()


if __name__ == "__main__":
    main()
