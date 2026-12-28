#!/bin/bash
# herdr-menu를 설치하거나 갱신한다. 설치 전에 기존 설치본을 백업한다.
set -euo pipefail
project=$(cd "$(dirname "$0")" && pwd)
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != --uninstall ]; }; then
    printf 'Usage: %s [--uninstall]\n' "$0" >&2
    exit 2
fi

python3 - "$project" "${1:-}" <<'PY'
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

project = Path(sys.argv[1])
uninstall = sys.argv[2] == "--uninstall"
app = Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app").resolve()
mods = app / "mods"
backups = project / ".install-backups"
NAME = "herdr-menu"
mod = mods / NAME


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
    if mod.is_dir():
        shutil.copytree(mod, folder / NAME)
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


def install():
    source = project / "src" / NAME
    check(source)
    backup = back_up("install")
    existed = mod.is_dir()
    try:
        sync(source, mod)
        check(mod)
    except BaseException:
        if existed:
            sync(backup / NAME, mod)
        elif mod.is_dir():
            shutil.rmtree(mod)
        raise
    print(f"Installed {mod}\nBackup {backup}")


def remove():
    backup = back_up("uninstall")
    if mod.is_dir():
        shutil.rmtree(mod)
        print(f"Removed {mod}")
    print(f"Backup {backup}")
    users = sorted(path.parent.name for path in mods.glob("*/menu.json"))
    if users:
        print(f"WARNING: 우클릭 메뉴가 열리지 않습니다. 메뉴를 쓰는 mod: {', '.join(users)}", file=sys.stderr)


try:
    remove() if uninstall else install()
except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
    sys.exit(str(error))
PY
