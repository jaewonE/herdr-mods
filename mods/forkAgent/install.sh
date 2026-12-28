#!/bin/bash
set -euo pipefail
project=$(cd "$(dirname "$0")" && pwd)
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != --uninstall ]; }; then
    printf 'Usage: %s [--uninstall]\n' "$0" >&2
    exit 2
fi

python3 - "$project" "${1:-}" <<'PY'
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile

project = Path(sys.argv[1])
uninstall = sys.argv[2] == "--uninstall"
app = Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app").resolve()
mod = app / "mods/agents-fork"
layout = app / "layouts/won-way.json"
settings = Path.home() / ".claude/settings.json"
source = project / "src/agents-fork"
backups = project / ".install-backups"
active = backups / "active.json"
lock = backups / ".lock"
events = ("SessionStart", "Stop")
hook = {"hooks": [{
    "type": "command",
    "command": shlex.quote(str(mod / "bin/claude-label.sh")),
    "timeout": 3,
}]}

def dump(data):
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode()

def read(path):
    return path.read_bytes() if path.is_file() else None

def replace(path, data, mode):
    if data is None:
        path.unlink(missing_ok=True)
        return
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)

def snapshot(folder):
    records = {}
    for name, path in (("layout", layout), ("settings", settings)):
        content = read(path)
        mode = stat.S_IMODE(path.stat().st_mode) if content is not None else 0o600
        if content is not None:
            replace(folder / f"{name}.json", content, 0o600)
        records[name] = (content, mode)
    return records

def switch_layout(data, old, new):
    tree = json.loads(data)
    nodes = [tree]
    matches = []
    while nodes:
        node = nodes.pop()
        if node.get("id") == "agents" and node.get("content", {}).get("mod") == old:
            matches.append(node)
        nodes.extend(node.get("children", []))
    if len(matches) != 1:
        raise ValueError(f"Expected one agents block using {old} in {layout}")
    matches[0]["content"]["mod"] = new
    updated, count = re.subn(rb'("mod"\s*:\s*")' + old.encode() + rb'(")', 
                            lambda m: m[1] + new.encode() + m[2], data)
    return updated if count == 1 and json.loads(updated) == tree else dump(tree)

def install_hooks(data):
    config = json.loads(data or b"{}")
    hooks = config.setdefault("hooks", {})
    for event in events:
        entries = hooks.setdefault(event, [])
        if hook in entries:
            raise ValueError(f"agents-fork hook already exists in {event}")
        entries.append(hook)
    return dump(config)

def remove_hooks(data, baseline):
    config = json.loads(data or b"{}")
    hooks = config.get("hooks", {})
    original_hooks = json.loads(baseline or b"{}").get("hooks", {})
    for event in events:
        entries = hooks.get(event, [])
        if hook in entries:
            entries.remove(hook)
            if not entries and event not in original_hooks:
                del hooks[event]
    if not hooks and "hooks" not in json.loads(baseline or b"{}"):
        config.pop("hooks", None)
    return dump(config) if config or baseline is not None else None

def update(path, before, after, mode):
    if read(path) != before:
        raise RuntimeError(f"Configuration changed during install or uninstall: {path}")
    if before != after:
        replace(path, after, mode)

def restore_if_current(path, written, original, mode):
    if read(path) == written:
        replace(path, original, mode)

def install():
    if active.exists() or mod.exists() or mod.is_symlink():
        raise RuntimeError("An agents-fork installation or directory already exists")
    subprocess.run(["herdr-app", "check", str(source)], check=True)
    backup = Path(tempfile.mkdtemp(prefix="install-", dir=backups))
    before = snapshot(backup)
    if before["layout"][0] is None:
        raise FileNotFoundError(layout)
    new_layout = switch_layout(before["layout"][0], "agents", "agents-fork")
    new_settings = install_hooks(before["settings"][0])
    replace(backup / "layout.installed.json", new_layout, 0o600)
    replace(backup / "settings.installed.json", new_settings, 0o600)
    replace(backup / "mod-state", b"agents-fork absent before installation\n", 0o600)
    # Stage the directory on the same filesystem, then expose the complete mod at once.
    stage = Path(tempfile.mkdtemp(prefix=".agents-fork-install-", dir=mod.parent))
    added = False
    try:
        shutil.copytree(source, stage / mod.name, ignore=shutil.ignore_patterns("*.d.ts", "jsconfig.json", ".DS_Store"))
        os.rename(stage / mod.name, mod)
        added = True
        subprocess.run(["herdr-app", "check", str(mod)], check=True)
        update(layout, before["layout"][0], new_layout, before["layout"][1])
        update(settings, before["settings"][0], new_settings, before["settings"][1])
        replace(active, dump({"app": str(app), "settings": str(settings), "backup": backup.name,
                              "modes": {name: value[1] for name, value in before.items()}}), 0o600)
    except BaseException:
        restore_if_current(settings, new_settings, *before["settings"])
        restore_if_current(layout, new_layout, *before["layout"])
        if added:
            shutil.rmtree(mod)
        raise
    finally:
        shutil.rmtree(stage)
    print(f"Installed {mod}\nBackup {backup}")

def warn_menu():
    if not (app / "mods/herdr-menu/main.js").is_file():
        print("WARNING: herdr-menu is not installed, so the Agents right-click menu will not open. "
              "Install it from the herdrMenu project.", file=sys.stderr)

# Replaces only the files of an installed mod. The layout and Claude settings stay as they are.
def update_mod():
    generated = lambda name: name.endswith(".d.ts") or name in ("jsconfig.json", ".DS_Store", "__pycache__")
    def files(root):
        return {path.relative_to(root) for path in root.rglob("*")
                if path.is_file() and not any(generated(part) for part in path.relative_to(root).parts)}

    subprocess.run(["herdr-app", "check", str(source)], check=True)
    backup = Path(tempfile.mkdtemp(prefix="update-", dir=backups))
    snapshot(backup)
    shutil.copytree(mod, backup / mod.name)
    before, after = files(mod), files(source)
    # first-message.md is meant to be edited in place: keep a changed one.
    message = Path("first-message.md")
    if message in before and (mod / message).read_bytes() != (source / message).read_bytes():
        after.discard(message)
        before.discard(message)
        print(f"Kept the installed {message}, which differs from the source")

    def put(folder, relative):
        (mod / relative).parent.mkdir(parents=True, exist_ok=True)
        replace(mod / relative, (folder / relative).read_bytes(), stat.S_IMODE((folder / relative).stat().st_mode))

    # main.js, then the module it imports, last: every step in between still loads.
    order = {"main.js": 1, "fork-menu.js": 2}
    try:
        for relative in sorted(after, key=lambda path: (order.get(path.name, 0), str(path))):
            put(source, relative)
        for relative in before - after:
            (mod / relative).unlink()
        subprocess.run(["herdr-app", "check", str(mod)], check=True)
    except BaseException:
        for relative in before:
            put(backup / mod.name, relative)
        for relative in after - before:
            (mod / relative).unlink(missing_ok=True)
        raise
    print(f"Updated {mod}\nBackup {backup}")

def remove():
    manifest = json.loads(active.read_bytes())
    if manifest["app"] != str(app) or manifest["settings"] != str(settings):
        raise RuntimeError("The current configuration paths differ from the installation")
    backup = backups / manifest["backup"]
    archive = Path(tempfile.mkdtemp(prefix="uninstall-", dir=backups))
    before = snapshot(archive)
    old_layout, old_settings = (read(backup / f"{name}.json") for name in ("layout", "settings"))
    new_layout = (old_layout if before["layout"][0] == read(backup / "layout.installed.json")
                  else switch_layout(before["layout"][0], "agents-fork", "agents"))
    new_settings = (old_settings if before["settings"][0] == read(backup / "settings.installed.json")
                    else remove_hooks(before["settings"][0], old_settings))
    layout_mode = manifest["modes"]["layout"] if new_layout == old_layout else before["layout"][1]
    settings_mode = manifest["modes"]["settings"] if new_settings == old_settings else before["settings"][1]
    if mod.exists():
        shutil.copytree(mod, archive / mod.name)
    removed = False
    try:
        update(settings, before["settings"][0], new_settings, settings_mode)
        update(layout, before["layout"][0], new_layout, layout_mode)
        if mod.exists():
            shutil.rmtree(mod)
            removed = True
        active.unlink()
    except BaseException:
        if removed:
            shutil.copytree(archive / mod.name, mod)
        restore_if_current(layout, new_layout, *before["layout"])
        restore_if_current(settings, new_settings, *before["settings"])
        raise
    print(f"Restored {layout} and {settings}\nBackup {archive}")

backups.mkdir(mode=0o700, exist_ok=True)
try:
    lock.mkdir(mode=0o700)
except FileExistsError:
    sys.exit("Another agents-fork installation operation holds the lock")
try:
    if uninstall:
        remove()
    else:
        update_mod() if active.exists() and mod.exists() else install()
        warn_menu()
except (OSError, ValueError, TypeError, RuntimeError, subprocess.CalledProcessError) as exc:
    sys.exit(str(exc))
finally:
    lock.rmdir()
PY
