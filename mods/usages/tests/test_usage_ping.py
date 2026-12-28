"""Unit tests for the Ping model selection in src/usages/usage.py (stdlib only, Python 3.9)."""
import importlib.util
import io
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("usage", str(ROOT / "src" / "usages" / "usage.py"))
usage = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(usage)

# Snapshots of the pre-change argument lists (only model/effort are templated now).
OLD_CLAUDE = ("--safe-mode", "--model", "claude-haiku-5-5", "--effort", "low",
              "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config",
              "--mcp-config", '{"mcpServers":{}}', "--disable-slash-commands", "--tools", "",
              "--settings", '{"autoMemoryEnabled":false,"disableAllHooks":true}',
              "--system-prompt", "Reply briefly.", "-p", "hi")
OLD_CODEX = ("--no-daemon", "exec", "--ignore-user-config", "--ignore-rules", "--ephemeral",
             "--skip-git-repo-check", "--sandbox", "read-only", "-m", "gpt-6-luna",
             "-c", "model_reasoning_effort=low", "-c", "mcp_servers={}",
             "-c", "project_doc_max_bytes=0", "-c", 'web_search="disabled"',
             "--enable", "skip_host_skill_discovery", "--disable", "plugins", "--disable", "hooks",
             "--disable", "memories", "--disable", "apps", "--disable", "shell_tool",
             "--disable", "unified_exec", "--color", "never", "hi")

AGY_MODELS = (
    "Fetching available models...\n"
    "gemini-4-neon-high\tGemini 4 Neon (High)\n"
    "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\n"
    "gemini-4-neon-medium\tGemini 4 Neon (Medium)\n"
    "gemini-4-neon-low\tGemini 4 Neon (Low)\n"
    "gemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n"
    "gemini-4-carbon-high\tGemini 4 Carbon (High)\n"
    "gemini-4-carbon-low\tGemini 4 Carbon (Low)\n"
    "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n"
    "gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\n"
    "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n"
    "gemini-pro-orchestrator-neon\tOrchestrator (Neon)\n"
    "gemini-pro-orchestrator\tOrchestrator (Carbon)\n"
    "claude-opus-5-5-low\tClaude Opus 5.5 (Low)\n"
    "gpt-oss-120b-medium\tGPT-OSS 120B (Medium)\n"
    "some-partner-model\tPartner Model (3P)\n"
)

CODEX_CACHE = {
    "fetched_at": "x", "etag": "y", "client_version": "z", "identity": {},
    "models": [
        {"slug": "gpt-b", "display_name": "GPT B", "visibility": "list", "supported_in_api": True,
         "priority": 2, "supported_reasoning_levels": [{"effort": "medium"}, {"effort": "high"}]},
        {"slug": "gpt-hidden", "display_name": "Hidden", "visibility": "hide", "supported_in_api": True,
         "priority": 0, "supported_reasoning_levels": [{"effort": "low"}]},
        {"slug": "gpt-a", "display_name": "GPT A", "visibility": "list", "supported_in_api": True,
         "priority": 1, "supported_reasoning_levels": [{"effort": "high"}, {"effort": "low"}]},
        {"slug": "gpt-noapi", "visibility": "list", "supported_in_api": False, "priority": 3,
         "supported_reasoning_levels": []},
        {"slug": "gpt-nopri", "visibility": "list", "supported_reasoning_levels": []},
    ],
}


class HomeCase(unittest.TestCase):
    """Points HERDR_APP_HOME (and CODEX_HOME) at temp folders so real settings are never touched."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = Path(self.tmp.name)
        patcher = mock.patch.dict(os.environ, {"HERDR_APP_HOME": str(self.home / "app"),
                                               "CODEX_HOME": str(self.home / "codex")})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self.tmp.cleanup)
        self.path = self.home / "app" / "data" / "usages-ping.json"

    def write_codex_cache(self, data=CODEX_CACHE):
        (self.home / "codex").mkdir(exist_ok=True)
        (self.home / "codex" / "models_cache.json").write_text(json.dumps(data))

    def run_main(self, *argv):
        buf = io.StringIO()
        with mock.patch.object(sys, "argv", ["usage.py", *argv]), redirect_stdout(buf):
            rc = usage.main()
        self.assertIsNone(rc)  # main returns normally -> exit code 0
        return json.loads(buf.getvalue())


class U1ConfigPath(unittest.TestCase):
    def test_env_first(self):
        with mock.patch.dict(os.environ, {"HERDR_APP_HOME": "/x/home"}):
            self.assertEqual(usage.ping_config_path("/a/mods/usages/usage.py"),
                             Path("/x/home/data/usages-ping.json"))

    def test_installed_location(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("HERDR_APP_HOME", None)
            script = Path(d) / "mods" / "usages" / "usage.py"
            script.parent.mkdir(parents=True)
            script.touch()
            self.assertEqual(usage.ping_config_path(str(script)),
                             Path(d).resolve() / "data" / "usages-ping.json")

    def test_default(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("HERDR_APP_HOME", None)
            self.assertEqual(usage.ping_config_path(str(ROOT / "src" / "usages" / "usage.py")),
                             Path.home() / ".config/herdr-app/data/usages-ping.json")


class U2ConfigIO(HomeCase):
    def test_missing_is_default(self):
        config, warning = usage.load_ping_config()
        self.assertEqual(config, {})
        self.assertIsNone(warning)
        self.assertEqual(usage.resolve_ping_model("claude", config), ("claude-haiku-5-5", "low", "default"))

    def test_set_writes_0600(self):
        res = usage.set_ping_model("claude", "haiku", "low")
        self.assertEqual(res, {"ok": True, "provider": "claude", "model": "haiku", "effort": "low"})
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        data = json.loads(self.path.read_text())
        self.assertEqual(data["version"], 1)
        self.assertEqual(data["providers"]["claude"]["model"], "haiku")
        self.assertIn("updated_at", data["providers"]["claude"])
        config, _ = usage.load_ping_config()
        self.assertEqual(usage.resolve_ping_model("claude", config), ("haiku", "low", "user"))

    def test_reset_single_and_all(self):
        usage.set_ping_model("claude", "haiku", "low")
        usage.set_ping_model("agy", "gemini-4-carbon-low")
        self.assertEqual(usage.reset_ping_model("claude"), {"ok": True, "reset": ["claude"]})
        self.assertEqual(set(json.loads(self.path.read_text())["providers"]), {"agy"})
        self.assertEqual(usage.reset_ping_model("all"), {"ok": True, "reset": ["claude", "codex", "agy"]})
        self.assertEqual(json.loads(self.path.read_text())["providers"], {})

    def test_corrupt_file(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("{not json")
        config, warning = usage.load_ping_config()
        self.assertEqual(config, {})
        self.assertEqual(warning, "설정 파일 손상, 기본값 사용")
        self.assertFalse(self.path.exists())
        self.assertEqual(len(list(self.path.parent.glob("usages-ping.json.corrupt-*"))), 1)

    def test_invalid_entry_ignored(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps({"version": 1, "providers": {
            "claude": "haiku", "codex": {"model": ""}, "agy": {"model": "gemini-4-carbon-low"}}}))
        config, warning = usage.load_ping_config()
        self.assertIsNone(warning)
        self.assertEqual(set(config), {"agy"})


class U3Validation(unittest.TestCase):
    def test_models(self):
        for bad in ("-rf", "a b", "x" * 81, "a;b", "", None):
            self.assertFalse(usage.valid_model(bad), bad)
        for good in ("gpt-6.2-sol", "gemini-4-carbon-low", "haiku", "x" * 80):
            self.assertTrue(usage.valid_model(good), good)

    def test_efforts(self):
        for good in usage.EFFORT_LADDER:
            self.assertTrue(usage.valid_effort(good))
        for bad in ("LOW", "huge", "", None, "low;"):
            self.assertFalse(usage.valid_effort(bad))

    def test_set_rejects(self):
        self.assertEqual(usage.set_ping_model("claude", "-rf", "low"), {"ok": False, "error": "잘못된 인자"})
        self.assertEqual(usage.set_ping_model("claude", "haiku", "huge"), {"ok": False, "error": "잘못된 인자"})
        self.assertEqual(usage.set_ping_model("nope", "haiku"), {"ok": False, "error": "알 수 없는 provider"})


class U4PingCommand(unittest.TestCase):
    def test_claude_snapshot(self):
        self.assertEqual(usage.ping_command("claude", "claude-haiku-5-5", "low"), OLD_CLAUDE)
        cmd = usage.ping_command("claude", "haiku", "medium")
        self.assertEqual(cmd[cmd.index("--model") + 1], "haiku")
        self.assertEqual(cmd[cmd.index("--effort") + 1], "medium")

    def test_codex_snapshot(self):
        self.assertEqual(usage.ping_command("codex", "gpt-6-luna", "low"), OLD_CODEX)
        cmd = usage.ping_command("codex", "gpt-6-sol", "minimal")
        self.assertEqual(cmd[cmd.index("-m") + 1], "gpt-6-sol")
        self.assertIn("model_reasoning_effort=minimal", cmd)
        self.assertIn("model_reasoning_effort=low", usage.ping_command("codex", "gpt-6-sol", None))

    def test_agy(self):
        cmd = usage.ping_command("agy", "gemini-4-carbon-low", None)
        self.assertEqual(cmd, ("--model", "gemini-4-carbon-low", "--disable-slash-commands", "--sandbox",
                               "--print-timeout", "25s", "-p", "hi"))
        self.assertNotIn("--effort", cmd)
        self.assertNotIn("--mode", cmd)


class U5Classify(unittest.TestCase):
    def test_model_samples(self):
        c = usage.classify_ping_error
        self.assertEqual(c("claude", "There's an issue with the selected model (claude-nope-9). It may not exist "
                                     "or you may not have access to it.", ""), "model")
        self.assertEqual(c("claude", "", '[claude-code:unrecognized_model] {"model":"x"}'), "model")
        self.assertEqual(c("codex", "", "warning: Model metadata for `gpt-nope-9` not found.\n"
                                        "ERROR: The 'gpt-nope-9' model is not supported when using Codex "
                                        "with a ChatGPT account."), "model")
        self.assertEqual(c("agy", "", 'error: invalid model selection (--model "gemini-3.8-flash-low" --effort '
                                      '"low"): --effort is not supported for model "gemini-3.8-flash-low"'),
                         "model")
        self.assertEqual(c("agy", "", 'error: invalid model selection (--model "x"): model x is not recognized '
                                      "as a known model or custom model in settings\nAvailable models: ..."),
                         "model")

    def test_codex_metadata_warning_alone(self):
        self.assertEqual(usage.classify_ping_error(
            "codex", "", "warning: Model metadata for `gpt-new` not found. Defaulting to fallback."), "other")

    def test_other_kinds(self):
        c = usage.classify_ping_error
        self.assertEqual(c("claude", "", "401 Unauthorized"), "auth")
        self.assertEqual(c("codex", "", "429 Too Many Requests"), "rate_limit")
        self.assertEqual(c("agy", "", "getaddrinfo ENOTFOUND api.example.com"), "network")
        self.assertEqual(c("claude", "", ""), "other")

    def test_patterns_are_provider_specific(self):
        self.assertEqual(usage.classify_ping_error("claude", "", "error: invalid model selection"), "other")


class U6Misclassification(unittest.TestCase):
    def test_rate_limit_overloaded(self):
        self.assertEqual(usage.classify_ping_error("claude", "", "429 rate limit: model overloaded"), "rate_limit")

    def test_auth_for_model(self):
        self.assertEqual(usage.classify_ping_error("codex", "", "invalid api key for model gpt-6-luna"), "auth")


class U7CodexCandidates(HomeCase):
    def test_list(self):
        self.write_codex_cache()
        res = usage.ping_candidates("codex")
        self.assertTrue(res["ok"])
        self.assertEqual([c["id"] for c in res["candidates"]], ["gpt-a", "gpt-b", "gpt-nopri"])
        self.assertEqual(res["candidates"][0], {"id": "gpt-a", "label": "GPT A", "effort": "low"})
        self.assertEqual(res["candidates"][1]["effort"], "medium")
        self.assertEqual(res["candidates"][2], {"id": "gpt-nopri", "label": "gpt-nopri", "effort": "low"})

    def test_exclude(self):
        self.write_codex_cache()
        res = usage.ping_candidates("codex", exclude="gpt-a")
        self.assertEqual([c["id"] for c in res["candidates"]], ["gpt-b", "gpt-nopri"])

    def test_missing_file(self):
        self.assertEqual(usage.ping_candidates("codex"), {"ok": False, "error": "모델 목록 없음"})

    def test_broken_file(self):
        (self.home / "codex").mkdir()
        (self.home / "codex" / "models_cache.json").write_text("[]")
        self.assertEqual(usage.ping_candidates("codex"), {"ok": False, "error": "모델 목록 없음"})


class U8AgyCandidates(unittest.TestCase):
    def run_agy(self, returncode=0, stdout=AGY_MODELS, exc=None):
        result = subprocess.CompletedProcess(["agy", "models"], returncode, stdout.encode("utf-8"), b"")
        run = mock.patch.object(usage.subprocess, "run",
                                side_effect=exc if exc else None, return_value=result)
        which = mock.patch.object(usage, "cli_path", return_value="/fake/agy")
        env = mock.patch.object(usage, "ping_env", return_value={})
        with run as m, which, env:
            res = usage.ping_candidates("agy")
        return res, m

    def test_parse(self):
        res, m = self.run_agy()
        self.assertTrue(res["ok"])
        self.assertEqual(res["candidates"], [
            {"id": "gemini-4-neon-low", "label": "Gemini 4 Neon", "effort": None},
            {"id": "gemini-4-carbon-low", "label": "Gemini 4 Carbon", "effort": None},
            {"id": "gemini-4-hydrogen-low", "label": "Gemini 4 Hydrogen", "effort": None},
        ])
        self.assertEqual(m.call_args[0][0], ["/fake/agy", "models"])

    def test_suffixless_family(self):
        out = usage.parse_agy_models("gemini-solo\tGemini Solo\ngemini-4-neon-medium\tGemini 4 Neon (Medium)\n")
        self.assertEqual([c["id"] for c in out], ["gemini-solo", "gemini-4-neon-medium"])

    def test_failure(self):
        res, _ = self.run_agy(returncode=1)
        self.assertEqual(res, {"ok": False, "error": "모델 목록 조회 실패"})
        res, _ = self.run_agy(stdout="Fetching available models...\n")
        self.assertEqual(res, {"ok": False, "error": "모델 목록 조회 실패"})
        res, _ = self.run_agy(exc=subprocess.TimeoutExpired("agy", 20))
        self.assertEqual(res, {"ok": False, "error": "모델 목록 조회 실패"})


class U9ClaudeCandidates(unittest.TestCase):
    def test_aliases(self):
        res = usage.ping_candidates("claude")
        self.assertEqual([c["id"] for c in res["candidates"]], ["haiku", "sonnet", "opus"])
        self.assertTrue(all(c["effort"] == "low" for c in res["candidates"]))

    def test_exclude(self):
        res = usage.ping_candidates("claude", exclude="sonnet")
        self.assertEqual([c["id"] for c in res["candidates"]], ["haiku", "opus"])


class U10Ping(HomeCase):
    def test_single_success(self):
        with mock.patch.object(usage, "ping_cli", return_value={"status": "success"}) as cli, \
                mock.patch.object(usage, "ping_candidates") as cands:
            res = usage.ping("claude")
        self.assertEqual(res, {"claude": {"status": "success", "model": "claude-haiku-5-5",
                                          "effort": "low", "source": "default"}})
        self.assertEqual(cli.call_count, 1)
        self.assertEqual(cli.call_args[0][3:], ("claude-haiku-5-5", "low"))
        cands.assert_not_called()

    def test_model_error_fetches_candidates(self):
        usage.set_ping_model("claude", "claude-nope-9", "low")
        listed = {"ok": True, "candidates": [{"id": "haiku", "label": "Haiku", "effort": "low"}]}
        with mock.patch.object(usage, "ping_cli", return_value={"status": "failed", "error_kind": "model"}), \
                mock.patch.object(usage, "ping_candidates", return_value=listed) as cands:
            res = usage.ping("claude")["claude"]
        cands.assert_called_once_with("claude", exclude="claude-nope-9")
        self.assertEqual(res["error_kind"], "model")
        self.assertEqual(res["error"], "모델 없음")
        self.assertEqual(res["source"], "user")
        self.assertEqual(res["candidates"], listed["candidates"])
        self.assertIsNone(res["candidates_error"])

    def test_candidates_failure(self):
        with mock.patch.object(usage, "ping_cli", return_value={"status": "failed", "error_kind": "model"}), \
                mock.patch.object(usage, "ping_candidates", return_value={"ok": False, "error": "모델 목록 조회 실패"}):
            res = usage.ping("agy")["agy"]
        self.assertEqual(res["candidates"], [])
        self.assertEqual(res["candidates_error"], "모델 목록 조회 실패")

    def test_auth_has_no_candidates(self):
        with mock.patch.object(usage, "ping_cli", return_value={"status": "failed", "error_kind": "auth"}), \
                mock.patch.object(usage, "ping_candidates") as cands:
            res = usage.ping("codex")["codex"]
        cands.assert_not_called()
        self.assertEqual(res["error"], "인증 오류")
        self.assertNotIn("candidates", res)

    def test_all_and_missing(self):
        def fake(provider, *_a):
            return {"status": "missing"} if provider == "agy" else {"status": "success"}
        with mock.patch.object(usage, "ping_cli", side_effect=fake):
            res = usage.ping()
        self.assertEqual(list(res), ["claude", "codex", "agy"])
        self.assertEqual(res["agy"], {"status": "missing"})

    def test_timeout_branch(self):
        proc = mock.MagicMock()
        proc.__enter__.return_value = proc
        proc.pid = 999999
        proc.communicate.side_effect = [subprocess.TimeoutExpired("x", 30), (b"", b"")]
        with mock.patch.object(usage, "cli_path", return_value="/fake/claude"), \
                mock.patch.object(usage.subprocess, "Popen", return_value=proc), \
                mock.patch.object(usage.os, "killpg"):
            res = usage.ping("claude")["claude"]
        self.assertEqual(res["error_kind"], "timeout")
        self.assertEqual(res["error"], "시간 초과")

    def test_cli_classifies_stdout_and_stderr(self):
        proc = mock.MagicMock()
        proc.__enter__.return_value = proc
        proc.returncode = 1
        proc.communicate.return_value = (b"There's an issue with the selected model (x).", b"")
        with mock.patch.object(usage, "cli_path", return_value="/fake/claude"), \
                mock.patch.object(usage.subprocess, "Popen", return_value=proc) as popen, \
                mock.patch.object(usage, "ping_candidates", return_value={"ok": True, "candidates": []}):
            res = usage.ping("claude")["claude"]
        self.assertEqual(res["error_kind"], "model")
        self.assertEqual(popen.call_args[1]["stderr"], subprocess.PIPE)

    def test_config_warning(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("garbage")
        with mock.patch.object(usage, "ping_cli", return_value={"status": "success"}):
            res = usage.ping("claude")["claude"]
        self.assertEqual(res["config_warning"], "설정 파일 손상, 기본값 사용")


class U11Cli(HomeCase):
    def test_commands(self):
        self.assertEqual(self.run_main("set-ping-model", "claude", "haiku"),
                         {"ok": True, "provider": "claude", "model": "haiku", "effort": "low"})
        cfg = self.run_main("ping-config")
        self.assertEqual(cfg["path"], str(self.path))
        self.assertEqual(cfg["providers"]["claude"], {"model": "haiku", "effort": "low", "source": "user"})
        self.assertEqual(cfg["providers"]["agy"]["source"], "default")
        models = self.run_main("ping-models", "claude", "--exclude", "haiku")
        self.assertEqual(models["current"], {"model": "haiku", "effort": "low", "source": "user"})
        self.assertEqual([c["id"] for c in models["candidates"]], ["sonnet", "opus"])
        self.assertEqual(self.run_main("reset-ping-model", "all"),
                         {"ok": True, "reset": ["claude", "codex", "agy"]})
        with mock.patch.object(usage, "ping_cli", return_value={"status": "success"}):
            self.assertEqual(list(self.run_main("ping", "codex")), ["codex"])
            self.assertEqual(list(self.run_main("ping")), ["claude", "codex", "agy"])

    def test_errors(self):
        unknown = {"ok": False, "error": "알 수 없는 provider"}
        bad = {"ok": False, "error": "잘못된 인자"}
        self.assertEqual(self.run_main(), unknown)
        self.assertEqual(self.run_main("nope"), unknown)
        self.assertEqual(self.run_main("ping", "nope"), unknown)
        self.assertEqual(self.run_main("ping-models", "nope"), unknown)
        self.assertEqual(self.run_main("set-ping-model", "nope", "haiku"), unknown)
        self.assertEqual(self.run_main("reset-ping-model", "nope"), unknown)
        self.assertEqual(self.run_main("set-ping-model", "claude"), bad)
        self.assertEqual(self.run_main("set-ping-model", "claude", "haiku", "--effort"), bad)
        self.assertEqual(self.run_main("set-ping-model", "claude", "--rf"), bad)
        self.assertEqual(self.run_main("ping-models"), bad)
        self.assertEqual(self.run_main("ping", "claude", "codex"), bad)
        self.assertEqual(self.run_main("reset-ping-model"), bad)

    def test_exception_is_json(self):
        with mock.patch.object(usage, "ping_config", side_effect=RuntimeError("boom")):
            self.assertEqual(self.run_main("ping-config"), {"ok": False, "error": "조회 실패"})


class U12SetEffortDefault(HomeCase):
    def test_codex_lowest(self):
        self.write_codex_cache()
        self.assertEqual(usage.set_ping_model("codex", "gpt-b")["effort"], "medium")
        self.assertEqual(usage.set_ping_model("codex", "gpt-unknown")["effort"], "low")

    def test_agy_ignores_effort(self):
        res = usage.set_ping_model("agy", "gemini-4-carbon-low", "high")
        self.assertIsNone(res["effort"])
        self.assertIsNone(json.loads(self.path.read_text())["providers"]["agy"]["effort"])

    def test_cli_agy_effort(self):
        res = self.run_main("set-ping-model", "agy", "gemini-4-carbon-low", "--effort", "high")
        self.assertEqual(res, {"ok": True, "provider": "agy", "model": "gemini-4-carbon-low", "effort": None})



class R1CorruptRace(HomeCase):
    """REVIEW High 1: a plain read never moves files without the lock, and re-checks under it."""

    def test_valid_write_during_read_survives(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("{broken")
        real = usage.parse_ping_file
        calls = []

        def racing(path):
            res = real(path)
            if not calls:  # the first (unlocked) read saw the broken file; a writer finishes now
                calls.append(1)
                self.path.write_text(json.dumps({"version": 1, "providers": {"claude": {"model": "haiku"}}}))
            return res
        with mock.patch.object(usage, "parse_ping_file", side_effect=racing):
            config, warning = usage.load_ping_config()
        self.assertEqual(config, {"claude": {"model": "haiku", "effort": None}})
        self.assertIsNone(warning)
        self.assertTrue(self.path.exists())
        self.assertEqual(list(self.path.parent.glob("*.corrupt-*")), [])

    def test_read_waits_for_lock(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("{broken")
        fd = os.open(str(self.path) + ".lock", os.O_RDWR | os.O_CREAT, 0o600)
        self.addCleanup(os.close, fd)
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_EX)
        with mock.patch.object(usage, "LOCK_TIMEOUT", 0.1):
            config, warning = usage.load_ping_config()
        self.assertEqual((config, warning), ({}, "설정 파일 손상, 기본값 사용"))
        self.assertTrue(self.path.exists())  # not moved while another process holds the lock

    def test_unique_corrupt_names(self):
        self.path.parent.mkdir(parents=True)
        with mock.patch.object(usage.time, "time", return_value=1000):
            for _ in range(3):
                self.path.write_text("{broken")
                usage.load_ping_config()
        names = sorted(p.name for p in self.path.parent.glob("usages-ping.json.corrupt-*"))
        self.assertEqual(len(names), 3)
        for name in names:
            self.assertRegex(name, r"^usages-ping\.json\.corrupt-1000-%d-\d+$" % os.getpid())

    def test_write_path_recovers_without_nested_lock(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("{broken")
        with mock.patch.object(usage, "acquire_lock", wraps=usage.acquire_lock) as lock:
            self.assertTrue(usage.set_ping_model("claude", "haiku", "low")["ok"])
        self.assertEqual(lock.call_count, 1)
        self.assertEqual(json.loads(self.path.read_text())["providers"]["claude"]["model"], "haiku")
        self.assertEqual(len(list(self.path.parent.glob("usages-ping.json.corrupt-*"))), 1)


class R2NonUtf8(HomeCase):
    """REVIEW Medium 1: undecodable bytes are a broken file, not a generic read error."""

    def test_load_recovers(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_bytes(b"\xff")
        config, warning = usage.load_ping_config()
        self.assertEqual((config, warning), ({}, "설정 파일 손상, 기본값 사용"))
        self.assertFalse(self.path.exists())

    def test_set_and_reset_recover(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_bytes(b"\xff\xfe")
        self.assertTrue(usage.set_ping_model("claude", "haiku", "low")["ok"])
        self.path.write_bytes(b"\xff")
        self.assertEqual(usage.reset_ping_model("all"), {"ok": True, "reset": ["claude", "codex", "agy"]})
        self.assertEqual(json.loads(self.path.read_text())["providers"], {})

    def test_io_error_is_not_corrupt(self):
        self.path.parent.mkdir(parents=True)
        self.path.write_text("{}")
        with mock.patch.object(Path, "read_bytes", side_effect=PermissionError()):
            config, warning = usage.load_ping_config()
        self.assertEqual((config, warning), ({}, "설정 파일 읽기 실패, 기본값 사용"))
        self.assertTrue(self.path.exists())


class R3Classify(unittest.TestCase):
    """REVIEW Medium 2: per-stream head/tail windows and explicit codes over informational text."""

    def test_stderr_after_long_stdout(self):
        self.assertEqual(usage.classify_ping_error("agy", "x" * 20000, "error: invalid model selection"), "model")

    def test_tail_of_long_stream(self):
        self.assertEqual(usage.classify_ping_error("claude", "", "y" * 20000 + "\n429 Too Many Requests"),
                         "rate_limit")

    def test_429_beats_informational_auth(self):
        self.assertEqual(usage.classify_ping_error(
            "codex", "authentication configuration already loaded", "429 too many requests"), "rate_limit")

    def test_informational_auth_alone_is_other(self):
        self.assertEqual(usage.classify_ping_error("codex", "authentication configuration already loaded", ""),
                         "other")

    def test_model_error_beats_codes(self):
        self.assertEqual(usage.classify_ping_error("claude", "401", "[claude-code:unrecognized_model]"), "model")

    def test_auth_phrases(self):
        c = usage.classify_ping_error
        self.assertEqual(c("claude", "", "Authentication failed"), "auth")
        self.assertEqual(c("claude", "", "error: authentication token is invalid"), "auth")


class R4PingModelsCurrent(HomeCase):
    """REVIEW Medium 3: ping-models keeps `current` when the list fails."""

    def test_failed_list_keeps_current(self):
        usage.set_ping_model("codex", "gpt-custom", "low")
        res = usage.ping_models("codex")
        self.assertEqual(res, {"ok": False, "error": "모델 목록 없음", "provider": "codex",
                               "current": {"model": "gpt-custom", "effort": "low", "source": "user"},
                               "candidates": []})


class R5CodexCacheDefense(HomeCase):
    """REVIEW Medium 6: broken cache entries are validated; candidate errors stay inside one provider."""

    def write(self, models):
        (self.home / "codex").mkdir(exist_ok=True)
        (self.home / "codex" / "models_cache.json").write_text(json.dumps({"models": models}))

    def test_bad_levels_and_names(self):
        self.write([
            {"slug": "gpt-a", "visibility": "list", "display_name": 42, "priority": 1,
             "supported_reasoning_levels": [{"effort": []}, {"effort": "turbo"}, "low", {"effort": "medium"}]},
            {"slug": "gpt-b", "visibility": "list", "display_name": ["x"], "priority": 2,
             "supported_reasoning_levels": {"effort": "low"}},
            {"slug": "gpt-c", "visibility": "list", "display_name": "  ", "priority": 3},
        ])
        res = usage.ping_candidates("codex")
        self.assertEqual(res["candidates"], [
            {"id": "gpt-a", "label": "gpt-a", "effort": "medium"},
            {"id": "gpt-b", "label": "gpt-b", "effort": "low"},
            {"id": "gpt-c", "label": "gpt-c", "effort": "low"},
        ])

    def test_unexpected_error_becomes_list_failure(self):
        with mock.patch.object(usage, "codex_candidates", side_effect=TypeError("boom")):
            self.assertEqual(usage.ping_candidates("codex"), {"ok": False, "error": "모델 목록 조회 실패"})

    def test_one_provider_crash_keeps_others(self):
        def fake(provider, *_a):
            return {"status": "failed", "error_kind": "model"} if provider == "codex" else {"status": "success"}
        with mock.patch.object(usage, "ping_cli", side_effect=fake), \
                mock.patch.object(usage, "codex_candidates", side_effect=TypeError("boom")):
            res = usage.ping()
        self.assertEqual(res["claude"]["status"], "success")
        self.assertEqual(res["agy"]["status"], "success")
        self.assertEqual(res["codex"]["candidates"], [])
        self.assertEqual(res["codex"]["candidates_error"], "모델 목록 조회 실패")

    def test_future_error_is_isolated(self):
        real = usage.ping_provider

        def boom(provider, *a):
            if provider == "agy":
                raise RuntimeError("x")
            return real(provider, *a)
        with mock.patch.object(usage, "ping_provider", side_effect=boom), \
                mock.patch.object(usage, "ping_cli", return_value={"status": "success"}):
            res = usage.ping()
        self.assertEqual(res["claude"]["status"], "success")
        self.assertEqual(res["agy"], {"status": "failed", "error_kind": "other", "error": "실패"})


class R6StrictValidation(unittest.TestCase):
    """REVIEW Low 2: trailing newlines are rejected."""

    def test_trailing_newline(self):
        for bad in ("haiku\n", "haiku\r\n", "haiku\nx", "\nhaiku"):
            self.assertFalse(usage.valid_model(bad), repr(bad))
        for bad in ("low\n", "low\nx"):
            self.assertFalse(usage.valid_effort(bad), repr(bad))
        self.assertTrue(usage.valid_model("gpt-6.5:x"))
        self.assertTrue(usage.valid_effort("low"))
        self.assertEqual(usage.set_ping_model("claude", "haiku\n"), {"ok": False, "error": "잘못된 인자"})


@unittest.skipUnless(shutil.which("node"), "node not installed")
class R7MainJs(unittest.TestCase):
    """REVIEW High 2, Medium 3-5, Low 1: main.js / ping-panel.js scenarios with Herdr stubbed (tests/js)."""

    def test_js_scenarios(self):
        out = subprocess.run(["node", "--no-warnings", "--import", "./js/hooks.mjs", "js/run.mjs"],
                             cwd=str(ROOT / "tests"), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                             timeout=60)
        text = out.stdout.decode("utf-8", "replace")
        self.assertEqual(out.returncode, 0, text)
        for name in ("full_ping_blocked_during_save", "init_loads_editing_candidates",
                     "editing_over_failure_keeps_reset", "close_during_single_ping_stays_closed",
                     "failed_full_ping_keeps_old_block_folded", "error_row_height"):
            self.assertIn("ok " + name, text)


if __name__ == "__main__":
    unittest.main()
