"""install.sh / uninstall.sh가 부르는 설치 프로그램. 사용: installer.py install|uninstall [레이아웃 이름]"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

project, action, layout_name = Path(__file__).resolve().parent, sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "won-way"
app = Path(os.environ.get("HERDR_APP_HOME") or Path.home() / ".config/herdr-app")
mod = app / "mods/agent-history"
layout = app / "layouts" / (layout_name + ".json")
source = project / "src/agent-history"
BLOCK_ID = "history"
BLOCK = {"id": BLOCK_ID, "type": "block", "content": {"mod": "agent-history"}, "size": {"weight": 0.8}, "min": 90}
REF_HEIGHT = 725  # px를 weight로 옮길 때 가정하는 sidebar-lists 높이. 기본 크기 207px이 새 기본값 weight 0.8과 같아지는 값
SKIP = {"gpui-kit.d.ts", "jsconfig.json", ".DS_Store", "__pycache__"}  # Herdr 소유 파일은 건드리지 않는다


def fail(message):
    sys.exit("error: " + message)


def own_files(root):
    return {p.relative_to(root) for p in root.rglob("*")
            if p.is_file() and not any(part in SKIP for part in p.relative_to(root).parts)}


def read_layout():
    if not layout.is_file():
        fail("레이아웃이 없습니다: %s" % layout)
    try:
        return json.loads(layout.read_text(encoding="utf-8"))
    except ValueError as error:
        fail("레이아웃 JSON을 읽지 못했습니다: %s" % error)


def lists_node(node):
    if isinstance(node, dict):
        if node.get("id") == "sidebar-lists" and isinstance(node.get("children"), list):
            return node
        for child in node.get("children") or []:
            found = lists_node(child)
            if found:
                return found
    return None


def block_index(children, mod_names):
    for i, child in enumerate(children):
        if isinstance(child, dict) and (child.get("content") or {}).get("mod") in mod_names:
            return i
    return -1


def write_layout(data):
    fd, temp = tempfile.mkstemp(prefix=".layout.", dir=layout.parent)
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        out.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    os.replace(temp, layout)


def weight_for(px, others):
    """px 높이를 weight로. 남은 공간을 나눠 갖는 형제 weight 합이 others일 때 겉보기 비율이 같아지는 값(REF_HEIGHT 가정)."""
    px = min(float(px), REF_HEIGHT * 0.6)
    return round(px * others / (REF_HEIGHT - px), 3)


def sibling_weights(children, state_nodes):
    """history를 뺀 형제 중 weight로 크기를 정한 블록의 weight 합. 저장된 상태(.state)의 값이 파일보다 우선한다."""
    total = 0.0
    for child in children:
        if not isinstance(child, dict) or child.get("id") == BLOCK_ID:
            continue
        size = (state_nodes.get(child.get("id")) or {}).get("size") or child.get("size") or {}
        if isinstance(size.get("weight"), (int, float)):
            total += size["weight"]
    return total or 2.0


def read_state_nodes():
    """저장된 클릭 상태(layouts/.state/<레이아웃>.json)의 nodes. 읽기만 한다(직접 고치면 안 된다)."""
    try:
        return json.loads((layout.parent / ".state" / (layout_name + ".json")).read_text(encoding="utf-8")).get("nodes") or {}
    except (OSError, ValueError):
        return {}


def migrate_state(weight):
    """저장된 history px를 실행 중인 앱의 layout.resize로 weight로 바꾼다. 못 하면 할 일을 안내하고 설치는 계속한다."""
    todo = "저장된 History 크기(px)가 남아 있습니다. Herdr를 켠 뒤 직접 실행하세요: herdr-app do layout.resize --id %s --weight %s" % (BLOCK_ID, weight)
    if app.resolve() != (Path.home() / ".config/herdr-app").resolve():
        return print("HERDR_APP_HOME이 기본 앱이 아니라 앱에 명령을 보내지 않았습니다. " + todo)
    try:
        shown = json.loads(subprocess.run(["herdr-app", "status"], capture_output=True, text=True, timeout=15, check=True).stdout)
        if shown.get("layout") != layout_name:
            return print("앱이 레이아웃 %s을 쓰는 중이 아니라 저장된 크기를 옮기지 않았습니다. %s을 쓸 때 다음을 실행하세요: herdr-app do layout.resize --id %s --weight %s"
                         % (layout_name, layout_name, BLOCK_ID, weight))
        subprocess.run(["herdr-app", "do", "layout.resize", "--id", BLOCK_ID, "--weight", str(weight)],
                       capture_output=True, text=True, timeout=15, check=True)
    except (OSError, ValueError, subprocess.SubprocessError):
        return print("실행 중인 앱에 명령을 보내지 못했습니다. " + todo)
    print("저장된 History 크기를 weight %s로 옮겼습니다." % weight)


def back_up(kind):
    (project / "backup").mkdir(exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix="agent-history-%s-%s-" % (kind, time.strftime("%Y%m%d-%H%M%S")), dir=project / "backup"))
    if layout.is_file():
        shutil.copy2(layout, folder / layout.name)
    if mod.is_dir():
        shutil.copytree(mod, folder / "mod")
    return folder


def sync(src, dst):
    wanted = own_files(src)
    for rel in sorted(wanted, key=lambda p: (p.name == "main.js", str(p))):  # main.js는 마지막에: 한 번에 다 갖춘 뒤 다시 읽힌다
        target = dst / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, temp = tempfile.mkstemp(prefix="." + target.name + ".", dir=target.parent)
        os.close(fd)
        shutil.copy2(src / rel, temp)
        os.replace(temp, target)
    if dst.is_dir():
        for rel in own_files(dst) - wanted - {Path("config.json")}:  # 사용자가 고친 config.json은 둔다
            (dst / rel).unlink()


def install():
    data = read_layout()
    lists = lists_node(data)
    if lists is None:
        fail("%s에 sidebar-lists 블록이 없습니다." % layout)
    children = lists["children"]
    spaces_at = block_index(children, {"spaces", "spaces-history"})
    agents_at = block_index(children, {"agents", "agents-fork"})
    if spaces_at < 0 or agents_at < 0:
        fail("sidebar-lists에서 Spaces나 Agents 블록을 찾지 못했습니다.")
    subprocess.run(["herdr-app", "check", str(source)], check=True)
    backup = back_up("install")
    sync(source, mod)
    example, config = mod / "config.example.json", mod / "config.json"
    if example.is_file() and not config.exists():
        shutil.copy2(example, config)
    subprocess.run(["herdr-app", "check", str(mod)], check=True)
    data = read_layout()  # 복사와 check 사이에 앱이 저장한 변경을 잃지 않게 쓰기 직전에 다시 읽는다
    lists = lists_node(data)
    if lists is None:
        fail("%s에 sidebar-lists 블록이 없습니다." % layout)
    children = lists["children"]
    have = block_index(children, {"agent-history"})
    converted = False
    if have >= 0:
        children[have] = dict(children[have], content=BLOCK["content"])  # 이미 있으면 모양만 새로 맞춘다
        size = children[have].get("size") or {}
        state = read_state_nodes()
        if "px" in size:  # 이전 설치의 px는 weight로. 이미 weight면 사용자 값을 둔다
            # 앱은 파일의 이 항목을 고치면 저장된 클릭을 버리므로, 사용자가 끌어 둔 px(.state)가 있으면 그 값을 옮긴다
            saved_px = ((state.get(BLOCK_ID) or {}).get("size") or {}).get("px")
            children[have]["size"] = {"weight": weight_for(saved_px or size["px"], sibling_weights(children, state))}
            converted = True
        write_layout(data)
        print("History 블록이 이미 있어 그대로 둡니다.")
    else:
        children.insert(block_index(children, {"spaces", "spaces-history"}) + 1, dict(BLOCK))
        write_layout(data)
        print("레이아웃에 History 블록을 넣었습니다: %s" % layout)
    print("설치: %s\n백업: %s" % (mod, backup))
    saved = (read_state_nodes().get(BLOCK_ID) or {}).get("size") or {}
    if "px" in saved and not converted:  # 파일을 고쳤다면 앱이 저장된 클릭을 스스로 버린다
        migrate_state(weight_for(saved["px"], sibling_weights(lists_node(read_layout())["children"], read_state_nodes())))


def uninstall():
    backup = back_up("uninstall")
    data = read_layout()
    lists = lists_node(data)
    if lists is not None:
        kept = [c for c in lists["children"] if not (isinstance(c, dict) and c.get("id") == BLOCK_ID
                                                      and (c.get("content") or {}).get("mod") == "agent-history")]
        if len(kept) != len(lists["children"]):
            lists["children"] = kept
            write_layout(data)
            print("레이아웃에서 History 블록을 뺐습니다.")
    if mod.is_dir():
        shutil.rmtree(mod)
        print("지움: %s" % mod)
    print("백업: %s" % backup)


install() if action == "install" else uninstall()
