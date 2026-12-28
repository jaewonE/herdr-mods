"""installer.py 시험. 임시 HERDR_APP_HOME과 가짜 herdr-app(PATH 앞)을 쓴다. 실제 앱에는 아무것도 보내지 않는다.
실행: /usr/bin/python3 -m unittest discover -s tests"""
import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

INSTALLER = Path(__file__).resolve().parent.parent / "installer.py"
FAKE = """#!/bin/sh
echo "$@" >> "$FAKE_LOG"
case "$1" in
  status) echo "{\\"layout\\": \\"$FAKE_LAYOUT\\"}" ;;
  do) [ -n "$FAKE_DO_FAIL" ] && exit 1 ;;
  ls) ;;
esac
[ "$1" = status ] && [ -n "$FAKE_STATUS_FAIL" ] && exit 1
exit 0
"""


def layout_doc(history_size):
    blocks = [{"id": "spaces", "type": "block", "content": {"mod": "spaces-history"}, "size": {"weight": 1.0}, "min": 90},
              {"id": "agents", "type": "block", "content": {"mod": "agents-fork"}, "size": {"weight": 1.0}, "min": 90}]
    if history_size is not None:
        blocks.insert(1, {"id": "history", "type": "block", "content": {"mod": "agent-history"}, "size": history_size, "min": 90})
    return {"id": "root", "type": "column", "children": [{"id": "sidebar-lists", "type": "column", "children": blocks}]}


class Installer(unittest.TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="ah-inst-"))
        self.home = self.root / "home"  # HOME: 기본 앱 폴더 = home/.config/herdr-app
        self.bin = self.root / "bin"
        self.bin.mkdir()
        fake = self.bin / "herdr-app"
        fake.write_text(FAKE)
        fake.chmod(fake.stat().st_mode | stat.S_IEXEC)
        self.log = self.root / "calls.log"
        self.log.write_text("")
        self.temp_app = self.root / "app"
        self.default_app = self.home / ".config/herdr-app"

    def prepare(self, app, history_size, state=None, name="won-way"):
        (app / "layouts/.state").mkdir(parents=True, exist_ok=True)
        (app / "layouts" / (name + ".json")).write_text(json.dumps(layout_doc(history_size)))
        if state is not None:
            (app / "layouts/.state" / (name + ".json")).write_text(json.dumps({"nodes": state}))
        return app

    def run_installer(self, action, app, app_env=True, layout="won-way", **extra):
        env = dict(os.environ, HOME=str(self.home), PATH=str(self.bin) + ":" + os.environ["PATH"], FAKE_LOG=str(self.log),
                   FAKE_LAYOUT=layout, PYTHONDONTWRITEBYTECODE="1")
        env.pop("HERDR_APP_HOME", None)
        if app_env:
            env["HERDR_APP_HOME"] = str(app)
        env.update(extra)
        return subprocess.run(["/usr/bin/python3", str(INSTALLER), action, layout], capture_output=True, text=True, env=env)

    def history(self, app, name="won-way"):
        data = json.loads((app / "layouts" / (name + ".json")).read_text())
        return [c for c in data["children"][0]["children"] if c["id"] == "history"]

    def calls(self):
        return self.log.read_text().splitlines()

    def installed(self, app):
        return (app / "mods/agent-history/main.js").is_file()

    def test_new_install_uses_weight_and_installs_mod(self):
        app = self.prepare(self.temp_app, None)
        result = self.run_installer("install", app)
        self.assertEqual(result.returncode, 0, result.stderr)
        block = self.history(app)
        self.assertEqual(len(block), 1)
        self.assertEqual(block[0]["size"], {"weight": 0.8})
        self.assertEqual(block[0]["min"], 90)
        kids = json.loads((app / "layouts/won-way.json").read_text())["children"][0]["children"]
        self.assertEqual([c["id"] for c in kids], ["spaces", "history", "agents"])
        self.assertTrue(self.installed(app))

    def test_px_207_and_226_move_to_weight(self):
        for px, expect in ((207, 0.8), (226, 0.906)):
            app = self.prepare(self.root / ("app%d" % px), {"px": px})
            self.assertEqual(self.run_installer("install", app).returncode, 0)
            size = self.history(app)[0]["size"]
            self.assertEqual(list(size), ["weight"])
            self.assertAlmostEqual(size["weight"], expect, delta=0.01)

    def test_user_px_moves_to_weight_in_proportion(self):
        app = self.prepare(self.root / "a", {"px": 300})
        self.run_installer("install", app)
        w = self.history(app)[0]["size"]["weight"]
        self.assertAlmostEqual(w, 300 * 2 / (725 - 300), delta=0.01)

    def test_saved_px_wins_over_file_px(self):
        state = {"history": {"size": {"px": 242.0}}, "spaces": {"size": {"weight": 0.5383463}}, "agents": {"size": {"weight": 1.4616538}}}
        app = self.prepare(self.temp_app, {"px": 207}, state=state)
        self.run_installer("install", app)
        self.assertAlmostEqual(self.history(app)[0]["size"]["weight"], 242 * 2 / (725 - 242), delta=0.01)

    def test_weight_is_kept(self):
        app = self.prepare(self.temp_app, {"weight": 1.7})
        self.assertEqual(self.run_installer("install", app).returncode, 0)
        self.assertEqual(self.history(app)[0]["size"], {"weight": 1.7})

    def test_twice_keeps_one_block_and_same_result(self):
        app = self.prepare(self.temp_app, {"px": 207})
        self.run_installer("install", app)
        first = (app / "layouts/won-way.json").read_text()
        self.assertEqual(self.run_installer("install", app).returncode, 0)
        self.assertEqual((app / "layouts/won-way.json").read_text(), first)
        self.assertEqual(len(self.history(app)), 1)

    def test_uninstall_removes_block_and_mod(self):
        app = self.prepare(self.temp_app, {"px": 207})
        self.run_installer("install", app)
        self.assertEqual(self.run_installer("uninstall", app).returncode, 0)
        self.assertEqual(self.history(app), [])
        self.assertFalse((app / "mods/agent-history").exists())

    def test_temp_home_never_sends_commands_to_the_app(self):
        app = self.prepare(self.temp_app, {"weight": 0.8}, state={"history": {"size": {"px": 242.0}}})
        result = self.run_installer("install", app)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse([c for c in self.calls() if c.startswith(("do", "status"))], self.calls())
        self.assertIn("--weight", result.stdout)  # 할 일을 안내한다
        self.assertEqual(json.loads((app / "layouts/.state/won-way.json").read_text())["nodes"]["history"]["size"], {"px": 242.0})

    def test_state_px_is_moved_with_layout_resize_on_default_app(self):
        state = {"history": {"size": {"px": 242.0}}, "spaces": {"size": {"weight": 0.5383463}}, "agents": {"size": {"weight": 1.4616538}}}
        app = self.prepare(self.default_app, {"weight": 0.8}, state=state)
        result = self.run_installer("install", app, app_env=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        resize = [c for c in self.calls() if c.startswith("do layout.resize")]
        self.assertEqual(len(resize), 1, self.calls())
        self.assertIn("--id history --weight", resize[0])
        self.assertAlmostEqual(float(resize[0].rsplit(" ", 1)[1]), 242 * 2 / (725 - 242), delta=0.01)

    def test_state_already_weight_sends_nothing(self):
        app = self.prepare(self.default_app, {"weight": 0.8}, state={"history": {"size": {"weight": 0.74}}})
        self.run_installer("install", app, app_env=False)
        self.assertFalse([c for c in self.calls() if c.startswith(("do", "status"))])

    def test_other_layout_in_use_only_advises(self):
        app = self.prepare(self.default_app, {"weight": 0.8}, state={"history": {"size": {"px": 242.0}}})
        result = self.run_installer("install", app, app_env=False, FAKE_LAYOUT="main")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse([c for c in self.calls() if c.startswith("do")])
        self.assertIn("herdr-app do layout.resize", result.stdout)

    def test_app_off_does_not_fail_install(self):
        app = self.prepare(self.default_app, {"weight": 0.8}, state={"history": {"size": {"px": 242.0}}})
        result = self.run_installer("install", app, app_env=False, FAKE_STATUS_FAIL="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--weight", result.stdout)
        self.assertTrue(self.installed(app))
        result = self.run_installer("install", app, app_env=False, FAKE_DO_FAIL="1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("--weight", result.stdout)


if __name__ == "__main__":
    unittest.main()
