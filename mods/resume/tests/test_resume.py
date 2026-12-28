"""resume 시험: python3 -B tests/test_resume.py (가짜 hc·usage.py, 실제 Herdr를 건드리지 않는다)."""
import fcntl
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
BIN = ROOT / "src/resume/bin"
FIXTURES = ROOT / "tests/fixtures"
sys.path.insert(0, str(BIN))
import resume_common as rc  # noqa: E402

H = 3600


def rows(five=None, weekly=None, five_reset=None, weekly_reset=None):
    out = []
    if five is not None:
        out.append({"label": "5시간", "pct": five, "reset": five_reset})
    if weekly is not None:
        out.append({"label": "주간", "pct": weekly, "reset": weekly_reset})
    return out


class ComputeDue(unittest.TestCase):
    now = 1_000_000

    def due(self, data):
        return rc.compute_due("claude", data, self.now)

    def test_five_hour_only(self):
        self.assertEqual(self.due(rows(100, 40, self.now + H, self.now + 90 * H)), (self.now + H + 60, None))

    def test_weekly_within_five_hours(self):
        self.assertEqual(self.due(rows(10, 100, self.now + H, self.now + 3 * H))[0], self.now + 3 * H + 60)
        self.assertEqual(self.due(rows(100, 100, self.now + 4 * H, self.now + 3 * H))[0], self.now + 4 * H + 60)

    def test_weekly_beyond_five_hours(self):
        due, reason = self.due(rows(100, 100, self.now + H, self.now + 6 * H))
        self.assertIsNone(due)
        self.assertIn("5시간 이후라 resume를 켜지 않았습니다", reason)

    def test_no_reset(self):
        self.assertIsNone(self.due(rows(0, 10, None, self.now + H))[0])
        self.assertIsNone(self.due(rows(weekly=10, weekly_reset=self.now + H))[0])

    def test_claude_model_weekly_row(self):
        data = rows(10, 10, self.now + H, self.now + H) + [{"label": "주간 Opus", "pct": 100, "reset": self.now + 9 * H}]
        self.assertIsNone(self.due(data)[0])

    def test_agy_uses_most_used_group(self):
        data = [{"label": "Gemini Pro 5시간", "pct": 20, "reset": self.now + H},
                {"label": "Gemini Flash 5시간", "pct": 90, "reset": self.now + 2 * H},
                {"label": "Gemini Pro 주간", "pct": 30, "reset": self.now + 50 * H}]
        self.assertEqual(rc.compute_due("agy", data, self.now)[0], self.now + 2 * H + 60)


class Scheduler(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="resume-test-"))
        self.state = self.dir / "state"
        self.env = dict(os.environ, FAKE_HC_DIR=str(self.dir), HERDR_RESUME_STATE_DIR=str(self.state),
                        HERDR_RESUME_HC=str(FIXTURES / "fake-hc"), HERDR_RESUME_USAGE=str(FIXTURES / "fake-usage.py"),
                        HERDR_RESUME_NOTIFY=str(FIXTURES / "fake-notify"))
        self.terminals = {}
        self.add("t1", "claude-code", 101)
        self.add("t2", "codex", 102)
        self.usage("claude", rows(100, 10, time.time() + H, time.time() + 50 * H))
        self.usage("codex", rows(100, 10, time.time() + H, time.time() + 50 * H))

    def tearDown(self):
        try:
            os.kill(int((self.state / "daemon.pid").read_text()), 9)
        except (OSError, ValueError):
            pass
        shutil.rmtree(self.dir, ignore_errors=True)

    # --- 도구 ---

    def add(self, address, app, pid, status="idle", **extra):
        self.terminals[address] = dict({"address": address, "state": "live", "labels": {},
                                        "status": {"app": app, "state": status}, "foreground": {"pid": pid}}, **extra)
        self.save()

    def read(self):
        return {t["address"]: t for t in json.loads((self.dir / "terminals.json").read_text())}

    def save(self):
        (self.dir / "terminals.json").write_text(json.dumps(list(self.terminals.values())))

    def change(self, address, event, **changes):
        with open(self.dir / "lock", "a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.terminals = self.read()
            self.terminals[address].update(changes)
            self.save()
        with open(self.dir / "events.jsonl", "a") as f:
            f.write(json.dumps({"method": "event", "params": {"type": event, "terminal": address, "data": {}}}) + "\n")

    def usage(self, provider, data):
        (self.dir / f"usage-{provider}.json").write_text(json.dumps({"ok": True, "rows": data}))

    def soon(self, provider, seconds=2):
        self.usage(provider, rows(100, 10, time.time() - 60 + seconds, time.time() + 50 * H))

    def toggle(self, address):
        result = subprocess.run([sys.executable, "-B", str(BIN / "resumectl"), "toggle", address],
                                env=self.env, capture_output=True, text=True, timeout=20)
        return result.returncode, json.loads(result.stdout)

    def running(self):
        path = self.state / "daemon.lock"
        if not path.exists():
            return False
        with open(path, "a") as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                return True
            return False

    def entries(self):
        try:
            return {e["address"]: e for e in json.loads((self.state / "state.json").read_text())["entries"]}
        except FileNotFoundError:
            return {}

    def wait(self, condition, what, timeout=12):
        end = time.time() + timeout
        while time.time() < end:
            if condition():
                return
            time.sleep(0.05)
        log = (self.state / "log").read_text() if (self.state / "log").exists() else ""
        self.fail(f"시간 초과: {what}\n{log}")

    def labels(self, address):
        return self.read()[address]["labels"]

    def calls(self, command):
        path = self.dir / "calls.jsonl"
        lines = path.read_text().splitlines() if path.exists() else []
        return [c for c in map(json.loads, lines) if c[0] == command]

    def notes(self):
        path = self.dir / "notifications"
        return path.read_text() if path.exists() else ""

    def assert_off(self, address):
        self.assertNotIn(address, self.entries())
        self.assertFalse([k for k in self.labels(address) if k.startswith("resume.")])

    def is_off(self, address):
        return address not in self.entries() and not [k for k in self.labels(address) if k.startswith("resume.")]

    def computed(self, address):
        return self.labels(address).get("resume.at", "").endswith("재개 예정")

    # --- 시험 ---

    def test_on_shows_time_and_off_stops_daemon(self):
        code, out = self.toggle("t1")
        self.assertEqual((code, out["message"]), (0, "resume 켜짐 · 초기화 시각 계산 중"))
        self.assertEqual(self.labels("t1")["resume.on"], "1")
        self.assertEqual(self.labels("t1")["resume.pid"], "101")
        self.wait(lambda: self.computed("t1"), "시각 계산")
        self.assertRegex(self.labels("t1")["resume.at"], r"^(\d\d/\d\d )?\d\d:\d\d 재개 예정$")
        self.assertTrue(self.running())
        self.assertEqual(self.toggle("t1")[1]["message"], "resume 꺼짐")
        self.assert_off("t1")
        self.wait(lambda: not self.running(), "스케줄러 종료")

    def test_weekly_far_gives_up(self):
        self.usage("claude", rows(100, 100, time.time() + H, time.time() + 9 * H))
        self.toggle("t1")
        self.wait(lambda: not self.running(), "포기 후 종료")
        self.assert_off("t1")
        self.assertIn("5시간 이후라 resume를 켜지 않았습니다", self.notes())

    def test_weekly_near(self):
        weekly = time.time() + 2 * H
        self.usage("claude", rows(10, 100, time.time() + H, weekly))
        self.toggle("t1")
        self.wait(lambda: self.computed("t1"), "시각 계산")
        self.assertAlmostEqual(self.entries()["t1"]["due_epoch"], weekly + 60, delta=1)

    def test_no_reset_and_usage_failure(self):
        self.usage("claude", rows(0, 0))
        (self.dir / "usage-codex.json").unlink()
        self.toggle("t1")
        self.toggle("t2")
        self.wait(lambda: not self.running(), "포기 후 종료")
        self.assert_off("t1")
        self.assert_off("t2")
        self.assertIn("초기화 시각이 없어", self.notes())
        self.assertIn("로그인 정보 없음", self.notes())

    def test_finished_terminal_and_replaced_agent(self):
        self.toggle("t1")
        self.toggle("t2")
        self.wait(lambda: self.computed("t1") and self.computed("t2"), "시각 계산")
        self.change("t1", "finished", state="finished", foreground=None, status=None)
        # 스케줄러는 상태 파일을 저장한 뒤 라벨을 지운다. 잠금 없이 읽으므로 둘 다 기다린다.
        self.wait(lambda: self.is_off("t1"), "종료된 터미널 해제")
        self.assertTrue(self.running())
        self.change("t2", "foreground", foreground={"pid": 999}, status=None)
        self.wait(lambda: not self.running(), "프로세스 교체 후 종료")
        self.assert_off("t2")
        self.assertFalse(self.calls("send"))

    def test_two_terminals_one_daemon_one_query(self):
        self.add("t3", "claude-code", 103)
        (self.dir / "usage-delay").write_text("3")
        self.toggle("t1")
        first = None
        self.wait(lambda: (self.state / "daemon.pid").exists(), "pid 파일")
        first = (self.state / "daemon.pid").read_text()
        self.toggle("t3")
        self.wait(lambda: self.computed("t1") and self.computed("t3"), "시각 계산")
        self.assertEqual((self.state / "daemon.pid").read_text(), first)
        self.assertEqual((self.state / "log").read_text().count("스케줄러 시작"), 1)
        self.assertEqual((self.dir / "usage-calls").read_text().split(), ["claude"])

    def deadline(self, status):
        self.soon("claude", 5)
        self.toggle("t1")
        self.wait(lambda: self.computed("t1"), "시각 계산")
        self.change("t1", "status", status={"app": "claude-code", "state": status})
        self.wait(lambda: not self.running(), "마감 후 종료")
        self.assert_off("t1")
        return self.calls("send")

    def test_deadline_idle(self):
        self.assertEqual(self.deadline("idle"), [["send", "t1", "작업 재개"]])

    def test_deadline_done(self):
        self.assertEqual(self.deadline("done"), [["send", "t1", "작업 재개"]])

    def test_deadline_error(self):
        self.assertEqual(self.deadline("error"), [["send", "t1", "작업 재개"]])

    def test_deadline_working(self):
        self.assertEqual(self.deadline("working"), [])
        self.assertIn("보내지 않았습니다", self.notes())

    def test_deadline_blocked(self):
        self.assertEqual(self.deadline("blocked"), [])

    def test_add_while_daemon_is_exiting(self):
        # 켜고 끄기를 종료 시점에 겹치게 반복해도, ON인 항목은 반드시 살아 있는 스케줄러가 처리한다.
        random.seed(7)
        for _ in range(12):
            self.toggle("t1")
            time.sleep(random.random() * 0.4)
            self.toggle("t1")
            time.sleep(random.random() * 0.2)
            self.toggle("t2")
            self.wait(lambda: self.computed("t2"), "항목 처리")
            self.assertTrue(self.running())
            self.toggle("t2")
        self.wait(lambda: not self.running(), "마지막 종료")
        self.assertEqual(self.entries(), {})

    def test_off_on_stale_event(self):
        for _ in range(5):
            self.toggle("t1")
            self.toggle("t1")
            self.toggle("t1")
            self.wait(lambda: self.computed("t1"), "마지막 ON 유지")
            time.sleep(0.2)
            self.assertIn("t1", self.entries())
            self.toggle("t1")

    def test_restart_cleans_stale_entries_and_orphan_labels(self):
        self.add("t3", "codex", 103)
        self.terminals = self.read()
        self.terminals["t3"]["labels"] = {"resume.on": "1", "resume.at": "09:00 재개 예정"}
        self.save()
        self.state.mkdir(parents=True)
        (self.state / "state.json").write_text(json.dumps({"entries": [
            {"address": "gone", "pid": 1, "provider": "claude", "due_epoch": time.time() + H, "token": "x"}]}))
        self.toggle("t1")
        self.wait(lambda: "gone" not in self.entries() and not self.labels("t3"), "정합성 복구")

    def test_off_does_not_signal_a_stale_pid(self):
        # 비정상 종료한 스케줄러의 pid 파일이 남고 그 번호를 다른 프로세스가 쓰는 경우.
        other = subprocess.Popen(["/bin/sleep", "30"])
        self.addCleanup(other.kill)
        self.state.mkdir(parents=True)
        (self.state / "daemon.pid").write_text(str(other.pid))
        self.terminals["t1"]["labels"] = {"resume.on": "1"}
        self.save()
        self.assertEqual(self.toggle("t1")[1]["message"], "resume 꺼짐")
        (self.state / "daemon.pid").unlink()
        with self.assertRaises(subprocess.TimeoutExpired):
            other.wait(timeout=1)

    def test_refusals(self):
        self.assertEqual(self.toggle("vps/t1")[0], 1)
        self.add("t9", "pi", 109)
        code, out = self.toggle("t9")
        self.assertEqual(code, 1)
        self.assertIn("지원하는 에이전트", out["error"])
        self.assertEqual(self.toggle("t404")[0], 1)
        self.assertFalse(self.running())
        self.assertEqual(self.entries(), {})


if __name__ == "__main__":
    unittest.main(verbosity=2)
