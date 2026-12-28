#!/bin/bash
# herdr-menu와 resume를 설치하거나 갱신한다. 설치 전에 기존 설치본과 won-way.json을 백업한다.
set -euo pipefail
project=$(cd "$(dirname "$0")" && pwd)
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != --uninstall ]; }; then
    printf 'Usage: %s [--uninstall]\n' "$0" >&2
    exit 2
fi

PYTHONDONTWRITEBYTECODE=1 python3 - "$project" "${1:-}" <<'PY'
import fcntl
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
import time

project = Path(sys.argv[1])
uninstall = sys.argv[2] == "--uninstall"
app = Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app").resolve()
mods = app / "mods"
layout = app / "layouts/won-way.json"
backups = project / ".install-backups"
NAMES = ("herdr-menu", "resume")


def generated(name):
    return name.endswith(".d.ts") or name in ("jsconfig.json", ".DS_Store", "__pycache__")


def files(root):
    if not root.is_dir():
        return set()
    return {path.relative_to(root) for path in root.rglob("*")
            if path.is_file() and not any(generated(part) for part in path.relative_to(root).parts)}


def back_up(kind):
    backups.mkdir(mode=0o700, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix=f"{kind}-{time.strftime('%Y%m%d-%H%M%S')}-", dir=backups))
    for name in NAMES:
        if (mods / name).is_dir():
            shutil.copytree(mods / name, folder / name)
    if layout.is_file():
        shutil.copy2(layout, folder / layout.name)
    return folder


def check(folder):
    subprocess.run(["herdr-app", "check", str(folder)], check=True)


def put(source, target):
    """한 파일을 원자적으로 바꾼다(실행 권한 유지)."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=f".{target.name}.", dir=target.parent)
    os.close(fd)
    shutil.copy2(source, temporary)
    os.replace(temporary, target)


def sync(source, target):
    wanted = files(source)
    if target.is_dir():
        for relative in sorted(wanted, key=lambda path: (path.name == "main.js", str(path))):
            put(source / relative, target / relative)
        for relative in files(target) - wanted:
            (target / relative).unlink()
        return
    # 새 mod는 다 만든 폴더를 한 번에 드러낸다.
    stage = Path(tempfile.mkdtemp(prefix=f".{target.name}-install-", dir=mods))
    try:
        for relative in wanted:
            put(source / relative, stage / target.name / relative)
        os.rename(stage / target.name, target)
    finally:
        shutil.rmtree(stage)


def resume_lib(folder):
    sys.path.insert(0, str(folder / "bin"))
    sys.modules.pop("resume_common", None)
    import resume_common
    sys.path.pop(0)
    return resume_common


def stop_daemon(rc):
    for _ in range(100):
        fd = rc.try_daemon_lock()
        if fd is not None:
            os.close(fd)
            return
        try:
            os.kill(int(rc.PID_FILE.read_text()), signal.SIGTERM)
        except (OSError, ValueError):
            pass
        time.sleep(0.1)
    raise RuntimeError("resume 스케줄러를 멈추지 못했습니다")


def install():
    for name in NAMES:
        check(project / "src" / name)
    backup = back_up("install")
    existed = {name: (mods / name).is_dir() for name in NAMES}
    try:
        if existed["resume"]:
            stop_daemon(resume_lib(mods / "resume"))
        for name in NAMES:
            sync(project / "src" / name, mods / name)
            check(mods / name)
    except BaseException:
        for name in NAMES:
            if existed[name]:
                sync(backup / name, mods / name)
            elif (mods / name).is_dir():
                shutil.rmtree(mods / name)
        raise
    finally:
        # 켜 둔 항목이 있으면 (새 코드든 되돌린 코드든) 스케줄러를 다시 띄운다.
        if (mods / "resume").is_dir():
            rc = resume_lib(mods / "resume")
            with rc.state_lock():
                if rc.load_state():
                    rc.ensure_daemon()
    for name in NAMES:
        print(f"Installed {mods / name}")
    print(f"Backup {backup}")
    if not (mods / "usages/usage.py").is_file():
        print("WARNING: mods/usages/usage.py 가 없어 resume를 켤 수 없습니다.", file=sys.stderr)


def remove():
    backup = back_up("uninstall")
    if (mods / "resume").is_dir():
        rc = resume_lib(mods / "resume")
        with rc.state_lock():
            rc.save_state({})
        stop_daemon(rc)
        with rc.state_lock():
            for terminal in rc.hc_json("ls", "--label", "resume.on=1").get("terminals", []):
                rc.clear_labels(terminal["address"])
    for name in NAMES:
        if (mods / name).is_dir():
            shutil.rmtree(mods / name)
            print(f"Removed {mods / name}")
    print(f"Backup {backup}")
    if (mods / "agents-fork/menu.json").is_file():
        print("WARNING: agents-fork의 우클릭 메뉴는 herdr-menu가 없으면 열리지 않습니다.", file=sys.stderr)


try:
    remove() if uninstall else install()
except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
    sys.exit(str(error))
PY
