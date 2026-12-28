"""resumectl과 resumed.py가 함께 쓰는 것: 상태 파일, 잠금, hc 호출, 라벨, 기준 시각 계산.

불변식: 라벨 resume.on 있음 <=> 상태 파일에 항목 있음 <=> 스케줄러 프로세스가 떠 있음.
라벨과 상태 파일은 state_lock() 안에서만 바꾼다.
"""
import contextlib
import fcntl
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

SEND_TEXT = "작업 재개"
# 마감 시 이 상태일 때만 보낸다. error는 한도에 걸린 에이전트(codex 실측)가 보고하는 상태다.
SEND_STATUSES = ("idle", "done", "error")
PROVIDERS = {"claude-code": "claude", "codex": "codex", "antigravity": "agy", "agy": "agy"}
LABELS = ("resume.on", "resume.pid", "resume.at")
WEEKLY_LIMIT_WAIT = 5 * 3600
MARGIN = 60

STATE_DIR = Path(os.environ.get("HERDR_RESUME_STATE_DIR") or Path.home() / ".local/state/herdr-resume")
STATE_FILE = STATE_DIR / "state.json"
STATE_LOCK = STATE_DIR / "state.lock"
DAEMON_LOCK = STATE_DIR / "daemon.lock"
PID_FILE = STATE_DIR / "daemon.pid"
LOG_FILE = STATE_DIR / "log"


class HcError(Exception):
    def __init__(self, message, not_found=False):
        super().__init__(message)
        self.not_found = not_found


def ensure_dir():
    STATE_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)


def log(message):
    ensure_dir()
    with open(LOG_FILE, "a", encoding="utf-8") as out:
        out.write(time.strftime("%Y-%m-%d %H:%M:%S ") + message + "\n")


def hc_path():
    return (os.environ.get("HERDR_RESUME_HC") or shutil.which("hc")
            or str(Path.home() / ".local/bin/hc"))


def hc(*args, timeout=30):
    """hc를 실행하고 stdout을 돌려준다."""
    try:
        result = subprocess.run([hc_path(), *args], capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError) as error:
        raise HcError("hc %s 실패: %s" % (args[0], error))
    if result.returncode != 0:
        text = result.stderr.strip() or result.stdout.strip() or "hc %s 실패" % args[0]
        try:
            detail = json.loads(text)["error"]
            raise HcError(detail.get("message") or text, detail.get("kind") == "not_found")
        except (ValueError, KeyError, TypeError, AttributeError):
            raise HcError(text, result.returncode == 3)
    return result.stdout


def hc_json(*args):
    try:
        return json.loads(hc(*args, "--json"))
    except ValueError:
        raise HcError("hc %s 출력이 JSON이 아닙니다" % args[0])


def get_terminal(address):
    return hc_json("get", address)


def agent_of(terminal):
    """에이전트 종류. 보고가 없으면 `hc ls`의 agent(실행 중인 프로그램 이름)를 본다."""
    app = (terminal.get("status") or {}).get("app")
    if app:
        return app
    for item in hc_json("ls").get("terminals", []):
        if item.get("address") == terminal.get("address"):
            return item.get("agent")
    return None


def foreground_pid(terminal):
    return (terminal.get("foreground") or {}).get("pid")


def mismatch(terminal, entry):
    """항목을 만들 때의 에이전트가 더는 그 터미널에 없으면 사유, 아니면 None."""
    if terminal.get("state") != "live":
        return "터미널이 종료됨"
    if foreground_pid(terminal) != entry["pid"]:
        return "에이전트 프로세스가 바뀜"
    app = (terminal.get("status") or {}).get("app")
    if app and PROVIDERS.get(app) != entry["provider"]:
        return "에이전트 종류가 바뀜"
    if not (terminal.get("labels") or {}).get("resume.on"):
        return "resume.on 라벨이 지워짐"
    return None


def set_labels(address, pid, at):
    hc("label", address, "resume.on=1", "resume.pid=%d" % pid, "resume.at=%s" % at)


def clear_labels(address):
    try:
        hc("label", address, *[key + "=" for key in LABELS])
    except HcError as error:
        if not error.not_found:
            log("%s 라벨 제거 실패: %s" % (address, error))


@contextlib.contextmanager
def state_lock():
    ensure_dir()
    with open(STATE_LOCK, "a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def load_state():
    """{address: {pid, provider, due_epoch, token}}"""
    try:
        data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        return {entry["address"]: entry for entry in data["entries"]}
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, KeyError, TypeError) as error:
        log("상태 파일을 읽지 못해 비웁니다: %s" % error)
        return {}


def save_state(entries):
    ensure_dir()
    fd, temporary = tempfile.mkstemp(prefix=".state.", dir=str(STATE_DIR))
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        json.dump({"version": 1, "entries": list(entries.values())}, out, ensure_ascii=False)
    os.replace(temporary, str(STATE_FILE))


def new_entry(address, pid, provider):
    return {"address": address, "pid": pid, "provider": provider, "due_epoch": None, "token": uuid.uuid4().hex}


def try_daemon_lock():
    """스케줄러가 없으면 잠근 파일 descriptor, 있으면 None."""
    ensure_dir()
    fd = os.open(str(DAEMON_LOCK), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        os.close(fd)
        return None
    return fd


def signal_daemon():
    """떠 있는 스케줄러만 깨운다. 남은 pid 파일의 번호는 다른 프로세스의 것일 수 있다."""
    fd = try_daemon_lock()
    if fd is not None:
        os.close(fd)
        return
    # 스케줄러는 신호 처리기를 건 뒤에 pid를 쓰고, 그 뒤에야 state_lock을 잡고 상태를 읽는다.
    # 호출자가 state_lock을 쥐고 있으므로 pid 파일이 아직 없으면 곧 새 상태를 읽는다.
    try:
        os.kill(int(PID_FILE.read_text()), signal.SIGUSR1)
    except (OSError, ValueError):
        pass


def ensure_daemon():
    """state_lock 안에서 부른다. 떠 있으면 깨우고, 없으면 분리 실행한다."""
    fd = try_daemon_lock()
    if fd is None:
        signal_daemon()
        return
    try:
        with contextlib.suppress(FileNotFoundError):
            PID_FILE.unlink()
        env = {key: value for key, value in os.environ.items() if not key.startswith("HC_")}
        env["HERDR_RESUME_LOCK_FD"] = str(fd)
        with open(LOG_FILE, "a") as out:
            # 잠긴 descriptor를 물려주어, 자식이 뜨는 사이에 두 번째 스케줄러가 생기지 않게 한다.
            subprocess.Popen(
                [sys.executable, "-B", str(Path(__file__).resolve().parent / "resumed.py")],
                stdin=subprocess.DEVNULL, stdout=out, stderr=out, env=env,
                pass_fds=(fd,), start_new_session=True, cwd=str(STATE_DIR))
    finally:
        os.close(fd)


def format_when(epoch, now=None):
    then = time.localtime(epoch)
    today = time.localtime(time.time() if now is None else now)
    return time.strftime("%H:%M" if then[:3] == today[:3] else "%m/%d %H:%M", then)


def compute_due(provider, rows, now):
    """사용량 rows로 실행 시각을 정한다. (due_epoch, None) 또는 (None, 포기 사유)."""
    def pct(row):
        return row.get("pct") or 0

    named = [row for row in rows if isinstance(row, dict) and isinstance(row.get("label"), str)]
    five = [row for row in named if row["label"].endswith("5시간")]
    weekly = [row for row in named if row["label"].startswith("주간") or row["label"].endswith("주간")]
    # agy는 모델 묶음마다 행이 있다: 가장 많이 쓴 묶음을 본다.
    f = max(five, key=lambda row: (pct(row), row.get("reset") or 0), default=None)
    f_reset = f.get("reset") if f else None

    exhausted = [row for row in weekly if pct(row) >= 100]
    if exhausted:
        if any(not row.get("reset") for row in exhausted):
            return None, "주간 한도의 초기화 시각이 없어 resume를 켜지 않았습니다"
        w_reset = max(row["reset"] for row in exhausted)
        if w_reset - now > WEEKLY_LIMIT_WAIT:
            return None, "주간 한도 초기화(%s)가 5시간 이후라 resume를 켜지 않았습니다" % time.strftime(
                "%m/%d %H:%M", time.localtime(w_reset))
        base = w_reset
        if f and pct(f) >= 100:
            if not f_reset:
                return None, "5시간 한도의 초기화 시각이 없어 resume를 켜지 않았습니다"
            base = max(base, f_reset)
    else:
        if not f_reset:
            return None, "5시간 한도의 초기화 시각이 없어 resume를 켜지 않았습니다"
        base = f_reset
    return base + MARGIN, None
