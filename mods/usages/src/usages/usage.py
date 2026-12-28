#!/usr/bin/python3
"""Print one provider's usage limits as a single JSON object on stdout.

Usage: usage.py claude|codex|agy
       usage.py ping [provider] | ping-config | ping-models <provider> [--exclude <model>]
       usage.py set-ping-model <provider> <model> [--effort <e>] | reset-ping-model <provider|all>
Success: {"ok": true, "plan"?: str, "rows": [{"label", "pct", "reset", "id"?}]}
Reset is epoch seconds or null. agy rows carry the CLI quota bucket ID.
Failure: {"ok": false, "error": "짧은 한국어 사유"}
Secrets (tokens) are never printed, logged or stored.
"""
import base64
from concurrent.futures import ThreadPoolExecutor
import fcntl
import itertools
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

TIMEOUT = 15
CLAUDE_AUTH_EXPIRED = "인증 만료(401)"
CLAUDE_REFRESH_COOLDOWN = 300
CLAUDE_REFRESH_TIMEOUT = 20
CLAUDE_AUTH_ENV = ("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
                   "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY")
PING_TIMEOUT = 30
PING_PROVIDERS = ("claude", "codex", "agy")
DEFAULT_PING_MODELS = {
    "claude": ("claude-haiku-5-5", "low"),
    "codex": ("gpt-6-luna", "low"),
    "agy": ("gemini-4-neon-low", None),
}
CLAUDE_PING_ARGS = ("--safe-mode", "--model", "{model}", "--effort", "{effort}",
                    "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config",
                    "--mcp-config", '{"mcpServers":{}}', "--disable-slash-commands", "--tools", "",
                    "--settings", '{"autoMemoryEnabled":false,"disableAllHooks":true}',
                    "--system-prompt", "Reply briefly.", "-p", "hi")
CODEX_PING_ARGS = ("--no-daemon", "exec", "--ignore-user-config", "--ignore-rules", "--ephemeral",
                   "--skip-git-repo-check", "--sandbox", "read-only", "-m", "{model}",
                   "-c", "model_reasoning_effort={effort}", "-c", "mcp_servers={}",
                   "-c", "project_doc_max_bytes=0", "-c", 'web_search="disabled"',
                   "--enable", "skip_host_skill_discovery", "--disable", "plugins", "--disable", "hooks",
                   "--disable", "memories", "--disable", "apps", "--disable", "shell_tool",
                   "--disable", "unified_exec", "--color", "never", "hi")
AGY_PING_ARGS = ("--model", "{model}", "--disable-slash-commands", "--sandbox",
                 "--print-timeout", "25s", "-p", "hi")
MODEL_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:\-]{0,79}\Z")
EFFORT_LADDER = ("none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")
EFFORT_RE = re.compile(r"(none|minimal|low|medium|high|xhigh|max|ultra)\Z")
AGY_EFFORT_SUFFIX = re.compile(r"-(none|minimal|low|medium|high|xhigh|max)$")
CLAUDE_CANDIDATES = (("haiku", "Haiku"), ("sonnet", "Sonnet"), ("opus", "Opus"))
CANDIDATES_TIMEOUT = 20
CLASSIFY_LIMIT = 4096  # bytes looked at from the head and from the tail of each stream
LOCK_TIMEOUT = 5
MODEL_ERROR_PATTERNS = {
    "claude": (re.compile(r"there's an issue with the selected model"),
               re.compile(r"\[claude-code:unrecognized_model\]")),
    "codex": (re.compile(r"model is not supported when using codex"),
              re.compile(r'"model_not_found"'),
              re.compile(r"the model .* does not exist")),
    "agy": (re.compile(r"invalid model selection"),
            re.compile(r"is not recognized as a known model")),
}
# Checked in order after the provider's model patterns: explicit codes and error phrases first,
# then weaker words that also show up in informational lines.
ERROR_PATTERNS = (
    ("rate_limit", re.compile(r"\b429\b|rate[ _-]?limit(ed)?\b|usage limit|quota exceeded|resource_exhausted"
                              r"|too many requests")),
    ("auth", re.compile(r"\b401\b|\b403\b|unauthori[sz]ed|unauthenticated|not logged in|please log in"
                        r"|login required|invalid api key|token expired|authentication (failed|error|required)")),
    ("network", re.compile(r"enotfound|econnrefused|econnreset|connection error|could not resolve"
                           r"|getaddrinfo|timed out")),
    ("auth", re.compile(r"\bauthentication\b.*\b(error|fail|invalid|expired|denied)")),
    ("network", re.compile(r"\bnetwork\b.*\b(error|fail|unreachable|down)")),
)
ERROR_TEXT = {"model": "모델 없음", "auth": "인증 오류", "rate_limit": "한도 초과",
              "network": "네트워크 오류", "timeout": "시간 초과", "other": "실패"}

def fail(msg):
    return {"ok": False, "error": msg}


def get_json(url, headers, *, body=None, timeout=TIMEOUT):
    req = urllib.request.Request(url, headers=headers, data=body)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8")), None
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return None, CLAUDE_AUTH_EXPIRED
        if e.code == 429:
            return None, "요청 한도 초과(429)"
        return None, "서버 오류(%d)" % e.code
    except (urllib.error.URLError, TimeoutError, OSError):
        return None, "네트워크 오류"
    except ValueError:
        return None, "응답 형식 오류"


def iso_to_epoch(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def refresh_claude_oauth():
    candidates = (Path.home() / ".local/bin/claude", Path("/opt/homebrew/bin/claude"),
                  Path("/usr/local/bin/claude"))
    executable = next((path for path in candidates if path.is_file() and os.access(path, os.X_OK)), None)
    if executable is None:
        return False

    temp_dir = Path(tempfile.gettempdir())
    cooldown = temp_dir / ("herdr-usages-claude-refresh-%d" % os.getuid())
    env = os.environ.copy()
    for name in CLAUDE_AUTH_ENV:
        env.pop(name, None)

    try:
        fd = os.open(cooldown, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "r+") as stamp:
            # Serialize refreshes and start the cooldown even if the CLI fails.
            fcntl.flock(stamp, fcntl.LOCK_EX | fcntl.LOCK_NB)
            last_attempt = stamp.read()
            now = time.time()
            if last_attempt and now - float(last_attempt) < CLAUDE_REFRESH_COOLDOWN:
                return False
            stamp.seek(0)
            stamp.write(str(now))
            stamp.truncate()
            stamp.flush()

            out = subprocess.run(
                [str(executable), "--model", "claude-haiku-5-5", "--effort", "low",
                 "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config",
                 "--disable-slash-commands", "--tools", "none", "-p", "just say yes"],
                cwd=temp_dir, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL, timeout=CLAUDE_REFRESH_TIMEOUT)
            return out.returncode == 0 and bool(out.stdout.strip())
    except (OSError, ValueError, subprocess.SubprocessError):
        return False


def claude_usage(*, keychain_timeout=10, usage_timeout=TIMEOUT):
    try:
        out = subprocess.run(
            ["security", "find-generic-password", "-s", "Claude Code-credentials", "-w"],
            capture_output=True, text=True, timeout=keychain_timeout)
        if out.returncode != 0:
            return fail("로그인 정보 없음")
        oauth = json.loads(out.stdout)["claudeAiOauth"]
        tok = oauth["accessToken"]
    except Exception:
        return fail("로그인 정보 없음")
    data, err = get_json("https://api.anthropic.com/api/oauth/usage", {
        "Authorization": "Bearer " + tok,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "claude-code-usage",
    }, timeout=usage_timeout)
    if err:
        return fail(err)
    rows = []
    for key, label in (("five_hour", "5시간"), ("seven_day", "주간"),
                       ("seven_day_opus", "주간 Opus"), ("seven_day_sonnet", "주간 Sonnet")):
        w = data.get(key) if isinstance(data, dict) else None
        if isinstance(w, dict) and num(w.get("utilization")) is not None:
            rows.append({"label": label, "pct": num(w["utilization"]), "reset": iso_to_epoch(w.get("resets_at"))})
    if not rows:
        return fail("사용량 정보 없음")
    res = {"ok": True, "rows": rows}
    plan = oauth.get("subscriptionType")
    if isinstance(plan, str) and plan.lower() in {"free", "pro", "max", "team", "enterprise"}:
        res["plan"] = plan.lower()
    return res


def claude():
    result = claude_usage()
    if result.get("error") == CLAUDE_AUTH_EXPIRED and refresh_claude_oauth():
        retry = claude_usage(keychain_timeout=3, usage_timeout=5)
        if retry["ok"]:
            return retry
    return result


def codex():
    try:
        with open(os.path.expanduser("~/.codex/auth.json")) as f:
            tk = json.load(f)["tokens"]
        tok, acc = tk["access_token"], tk["account_id"]
    except Exception:
        return fail("로그인 정보 없음")
    data, err = get_json("https://chatgpt.com/backend-api/wham/usage", {
        "Authorization": "Bearer " + tok,
        "ChatGPT-Account-Id": acc,
        "User-Agent": "codex-cli",
    })
    if err:
        return fail(err)
    rl = (data or {}).get("rate_limit") or {}
    rows = []
    for key, label in (("primary_window", "5시간"), ("secondary_window", "주간")):
        w = rl.get(key)
        if isinstance(w, dict) and num(w.get("used_percent")) is not None:
            rows.append({"label": label, "pct": num(w["used_percent"]), "reset": num(w.get("reset_at"))})
    if not rows:
        return fail("사용량 정보 없음")
    res = {"ok": True, "rows": rows}
    if isinstance(data.get("plan_type"), str):
        res["plan"] = data["plan_type"]
    return res


def agy_plan():
    prefix = "go-keyring-base64:"
    try:
        out = subprocess.run(
            ["security", "find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
            capture_output=True, text=True, timeout=4, check=True)
        secret = out.stdout.strip()
        if not secret.startswith(prefix):
            return None
        token = json.loads(base64.b64decode(secret[len(prefix):], validate=True))["token"]["access_token"]
        body = json.dumps({"metadata": {
            "ideType": "ANTIGRAVITY", "platform": "DARWIN_ARM64", "pluginType": "GEMINI",
        }}).encode("utf-8")
        data, err = get_json("https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", {
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
            "User-Agent": "antigravity/cli/1.5.12 darwin/arm64",
        }, body=body, timeout=4)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        return None
    if err or not isinstance(data, dict):
        return None
    tier = data.get("paidTier")
    if tier is None:
        return "free"
    name = tier.get("name") if isinstance(tier, dict) else None
    return {"Google AI Pro": "pro", "Google AI Ultra": "ultra"}.get(name) if isinstance(name, str) else None


def agy_rows(groups):
    if not isinstance(groups, list):
        raise ValueError("Invalid agy quota groups")
    rows = {}
    for group in groups:
        name = (group.get("name") or "").strip()
        if "claude" in name.lower() or "gpt" in name.lower():
            continue
        label = name[:-len(" models")] if name.lower().endswith(" models") else name
        buckets = group["buckets"]
        if not isinstance(buckets, list):
            raise ValueError("Invalid agy quota buckets")
        for bucket in sorted(buckets, key=lambda entry: entry.get("window") != "5h"):
            bucket_id = bucket["id"]
            window = bucket.get("window") or ""
            if not isinstance(bucket_id, str) or not bucket_id or not isinstance(window, str):
                raise ValueError("Invalid agy quota bucket")
            remaining = bucket.get("remaining_fraction")
            if bucket_id.startswith("3p-") or remaining is None:
                continue
            fraction = num(remaining)
            if fraction is None or not 0 <= fraction <= 1:
                raise ValueError("Invalid agy quota fraction")
            period = {"weekly": "주간", "5h": "5시간"}.get(window, window)
            rows.setdefault(bucket_id, {
                "id": bucket_id,
                "label": f"{label or bucket_id} {period}".strip(),
                "pct": (1 - fraction) * 100,
                "reset": iso_to_epoch(bucket.get("reset_time")),
            })
    return list(rows.values())


def agy():
    exe = os.path.expanduser("~/.local/bin/agy")
    try:
        out = subprocess.run([exe, "-p", "/usage", "--output-format", "json"],
                             capture_output=True, text=True, timeout=40)
    except FileNotFoundError:
        return fail("agy 없음")
    except subprocess.TimeoutExpired:
        return fail("시간 초과")
    except OSError:
        return fail("조회 실패")
    if out.returncode != 0:
        return fail("조회 실패")
    try:
        data = json.loads(out.stdout)
        if data["status"] != "SUCCESS" or data["command"]["name"] != "usage":
            return fail("조회 실패")
        rows = agy_rows(data["command"]["data"]["groups"])
    except (AttributeError, KeyError, TypeError, ValueError):
        return fail("응답 형식 오류")
    res = {"ok": True, "rows": rows}
    plan = agy_plan()
    if plan:
        res["plan"] = plan
    return res


def cli_path(provider, home):
    paths = [str(home / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", os.defpath]
    return shutil.which(provider) or shutil.which(provider, path=os.pathsep.join(paths))


def ping_env(provider, home, scratch):
    env = os.environ.copy()
    if provider == "claude":
        for name in (*CLAUDE_AUTH_ENV, "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"):
            env.pop(name, None)
    elif provider == "codex":
        auth = Path(env.get("CODEX_HOME") or home / ".codex") / "auth.json"
        codex_home = scratch / "codex-home"
        codex_home.mkdir(mode=0o700)
        if auth.is_file():
            shutil.copyfile(auth, codex_home / "auth.json")
            (codex_home / "auth.json").chmod(0o600)
        env["CODEX_HOME"] = str(codex_home)
        env.pop("OPENAI_API_KEY", None)
    else:
        # macOS resolves the login keychain through HOME. Keep just that path
        # available so agy can sign in without reading any personal configuration.
        agy_home = scratch / "agy-home"
        library = agy_home / "Library"
        library.mkdir(parents=True)
        (library / "Keychains").symlink_to(home / "Library/Keychains", target_is_directory=True)
        for name in ("XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "ANTIGRAVITY_GEMINI_DIR",
                     "ANTIGRAVITY_CONFIG_REL_DIR", "ANTIGRAVITY_APP_DATA_DIR", "AGY_ACCOUNT"):
            env.pop(name, None)
        env.update(HOME=str(agy_home), AGY_CLI_DISABLE_AUTO_UPDATE="1")
    return env


# ---- Ping model configuration ----

def ping_config_path(script=None):
    home = os.environ.get("HERDR_APP_HOME")
    if home:
        return Path(home) / "data" / "usages-ping.json"
    here = Path(script or __file__).resolve()
    if here.parents[0].name == "usages" and here.parents[1].name == "mods":
        return here.parents[2] / "data" / "usages-ping.json"
    return Path.home() / ".config" / "herdr-app" / "data" / "usages-ping.json"


def valid_model(model):
    return isinstance(model, str) and bool(MODEL_RE.fullmatch(model))


def valid_effort(effort):
    return isinstance(effort, str) and bool(EFFORT_RE.fullmatch(effort))


CORRUPT_WARNING = "설정 파일 손상, 기본값 사용"
READ_WARNING = "설정 파일 읽기 실패, 기본값 사용"
_corrupt_seq = itertools.count(1)


def parse_ping_file(path):
    """Read without side effects. Return (raw dict, state): state is None, "io" or "corrupt"."""
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return {}, None
    except OSError:
        return {}, "io"
    try:
        data = json.loads(raw.decode("utf-8"))  # UnicodeDecodeError is a ValueError
        if not isinstance(data, dict) or not isinstance(data.get("providers", {}), dict):
            raise ValueError("bad schema")
        return data, None
    except (ValueError, RecursionError):
        return {}, "corrupt"


def corrupt_name(path):
    """A name no other run can take: epoch, pid and a per-process counter."""
    while True:
        name = "%s.corrupt-%d-%d-%d" % (path, int(time.time()), os.getpid(), next(_corrupt_seq))
        if not os.path.lexists(name):
            return name


def recover_corrupt_locked(path):
    """Caller holds the config lock. Re-read; set the file aside only if it is still broken."""
    data, state = parse_ping_file(path)
    if state == "corrupt":
        try:
            os.replace(str(path), corrupt_name(path))
        except OSError:
            pass
        return {}, CORRUPT_WARNING
    return data, READ_WARNING if state == "io" else None


def acquire_lock(path):
    """Return (fd, None) with an exclusive flock on <path>.lock, or (None, error text)."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        lock_fd = os.open(str(path) + ".lock", os.O_RDWR | os.O_CREAT, 0o600)
    except OSError:
        return None, "저장 실패"
    deadline = time.monotonic() + LOCK_TIMEOUT
    while True:
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return lock_fd, None
        except BlockingIOError:
            if time.monotonic() >= deadline:
                os.close(lock_fd)
                return None, "저장 실패(잠금)"
            time.sleep(0.05)
        except OSError:
            os.close(lock_fd)
            return None, "저장 실패"


def read_ping_file(path):
    """Return (raw dict, warning). Plain reads never move files; a broken file is set aside
    as <path>.corrupt-<epoch>-<pid>-<seq> under the write lock, after reading it again."""
    data, state = parse_ping_file(path)
    if state is None:
        return data, None
    if state == "io":
        return {}, READ_WARNING
    lock_fd, _ = acquire_lock(path)
    if lock_fd is None:
        return {}, CORRUPT_WARNING
    try:
        return recover_corrupt_locked(path)
    finally:
        os.close(lock_fd)


def load_ping_config(path=None):
    """Return ({provider: {"model", "effort"}}, warning) with invalid entries dropped."""
    data, warning = read_ping_file(path or ping_config_path())
    providers = {}
    for provider, entry in (data.get("providers") or {}).items():
        if provider not in PING_PROVIDERS or not isinstance(entry, dict) or not valid_model(entry.get("model")):
            continue
        effort = entry.get("effort")
        providers[provider] = {"model": entry["model"],
                               "effort": effort if provider != "agy" and valid_effort(effort) else None}
    return providers, warning


def resolve_ping_model(provider, config):
    entry = config.get(provider)
    default_model, default_effort = DEFAULT_PING_MODELS[provider]
    if entry:
        effort = entry.get("effort")
        if provider != "agy" and not effort:
            effort = default_effort
        return entry["model"], effort, "user"
    return default_model, default_effort, "default"


def update_ping_config(mutate, path=None):
    """Lock, read, mutate(providers dict), write atomically (0600). Return error text or None."""
    path = path or ping_config_path()
    lock_fd, err = acquire_lock(path)
    if lock_fd is None:
        return err
    try:
        data, state = parse_ping_file(path)
        if state == "io":
            return "저장 실패"
        if state == "corrupt":
            data, _ = recover_corrupt_locked(path)  # lock already held: no nested flock
        providers = data.get("providers") if isinstance(data.get("providers"), dict) else {}
        mutate(providers)
        out = {"version": 1, "providers": providers}
        tmp = tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=str(path.parent),
                                          prefix=".usages-ping-", suffix=".tmp", delete=False)
        try:
            with tmp:
                json.dump(out, tmp, ensure_ascii=False, indent=2)
                tmp.write("\n")
            os.chmod(tmp.name, 0o600)
            os.replace(tmp.name, str(path))
        except OSError:
            try:
                os.unlink(tmp.name)
            except OSError:
                pass
            return "저장 실패"
        return None
    except OSError:
        return "저장 실패"
    finally:
        os.close(lock_fd)


def now_iso():
    return datetime.now().astimezone().isoformat(timespec="seconds")


def set_ping_model(provider, model, effort=None, path=None):
    if provider not in PING_PROVIDERS:
        return fail("알 수 없는 provider")
    if not valid_model(model) or (effort is not None and not valid_effort(effort)):
        return fail("잘못된 인자")
    if provider == "agy":
        effort = None
    elif effort is None:
        listed = ping_candidates(provider)
        effort = next((c["effort"] for c in listed.get("candidates", []) if c["id"] == model and c["effort"]),
                      "low")

    def mutate(providers):
        providers[provider] = {"model": model, "effort": effort, "updated_at": now_iso()}

    err = update_ping_config(mutate, path)
    if err:
        return fail(err)
    return {"ok": True, "provider": provider, "model": model, "effort": effort}


def reset_ping_model(target, path=None):
    if target != "all" and target not in PING_PROVIDERS:
        return fail("알 수 없는 provider")
    names = list(PING_PROVIDERS) if target == "all" else [target]

    def mutate(providers):
        for name in names:
            providers.pop(name, None)

    err = update_ping_config(mutate, path)
    if err:
        return fail(err)
    return {"ok": True, "reset": names}


def ping_config():
    path = ping_config_path()
    config, warning = load_ping_config(path)
    providers = {}
    for provider in PING_PROVIDERS:
        model, effort, source = resolve_ping_model(provider, config)
        providers[provider] = {"model": model, "effort": effort, "source": source}
    res = {"ok": True, "path": str(path), "providers": providers}
    if warning:
        res["config_warning"] = warning
    return res


# ---- Ping candidates ----

def lowest_effort(levels):
    if not isinstance(levels, list):
        return "low"
    names = {lv.get("effort") for lv in levels if isinstance(lv, dict) and isinstance(lv.get("effort"), str)}
    return next((effort for effort in EFFORT_LADDER if effort in names), "low")


def codex_candidates():
    path = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "models_cache.json"
    try:
        models = json.loads(path.read_text(encoding="utf-8"))["models"]
        if not isinstance(models, list):
            raise ValueError("models")
    except (OSError, ValueError, KeyError, TypeError):
        return None
    listed = [m for m in models if isinstance(m, dict) and m.get("visibility") == "list"
              and m.get("supported_in_api") is not False and valid_model(m.get("slug"))]
    listed.sort(key=lambda m: (num(m.get("priority")) is None, num(m.get("priority")) or 0))
    out = []
    for m in listed:
        label = m.get("display_name")
        label = label.strip() if isinstance(label, str) else ""
        out.append({"id": m["slug"], "label": label[:80] or m["slug"],
                    "effort": lowest_effort(m.get("supported_reasoning_levels"))})
    return out


def parse_agy_models(text):
    families = {}
    for line in text.splitlines():
        if "\t" not in line:
            continue
        model_id, label = (part.strip() for part in line.split("\t", 1))
        lower = (model_id + " " + label).lower()
        if (not valid_model(model_id) or model_id.startswith(("claude-", "gpt-"))
                or "orchestrator" in lower or re.search(r"\b3p\b", label.lower())):
            continue
        match = AGY_EFFORT_SUFFIX.search(model_id)
        family = model_id[:match.start()] if match else model_id
        rank = EFFORT_LADDER.index(match.group(1)) if match else -1
        clean = re.sub(r"\s*\([^)]*\)\s*$", "", label) or model_id
        best = families.get(family)
        if best is None or rank < best[0]:
            families[family] = (rank, model_id, clean)
    return [{"id": model_id, "label": label, "effort": None} for _, model_id, label in families.values()]


def agy_candidates():
    home = Path.home()
    executable = cli_path("agy", home)
    if executable is None:
        return None
    try:
        with tempfile.TemporaryDirectory(prefix="herdr-usages-models-") as path:
            scratch = Path(path)
            out = subprocess.run([executable, "models"], cwd=path, env=ping_env("agy", home, scratch),
                                 stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL, timeout=CANDIDATES_TIMEOUT)
    except (OSError, subprocess.SubprocessError):
        return None
    if out.returncode != 0:
        return None
    found = parse_agy_models(out.stdout.decode("utf-8", "replace"))
    return found or None


def ping_candidates(provider, exclude=None):
    """Never raises: broken candidate data becomes this provider's list failure."""
    try:
        return _ping_candidates(provider, exclude)
    except Exception:
        return fail("모델 목록 조회 실패")


def _ping_candidates(provider, exclude=None):
    if provider == "claude":
        found = [{"id": i, "label": label, "effort": "low"} for i, label in CLAUDE_CANDIDATES]
    elif provider == "codex":
        found = codex_candidates()
        if found is None:
            return fail("모델 목록 없음")
    elif provider == "agy":
        found = agy_candidates()
        if found is None:
            return fail("모델 목록 조회 실패")
    else:
        return fail("알 수 없는 provider")
    return {"ok": True, "candidates": [c for c in found if c["id"] != exclude]}


def ping_models(provider, exclude=None):
    if provider not in PING_PROVIDERS:
        return fail("알 수 없는 provider")
    config, _ = load_ping_config()
    model, effort, source = resolve_ping_model(provider, config)
    current = {"model": model, "effort": effort, "source": source}
    res = ping_candidates(provider, exclude=exclude)
    if not res["ok"]:
        # Keep `current` so the editor can still show it and offer [기본값].
        return {"ok": False, "error": res["error"], "provider": provider, "current": current, "candidates": []}
    return {"ok": True, "provider": provider, "current": current, "candidates": res["candidates"]}


# ---- Ping ----

def ping_command(provider, model, effort):
    if provider == "agy":
        template = AGY_PING_ARGS
    elif provider == "claude":
        template = CLAUDE_PING_ARGS
    else:
        template = CODEX_PING_ARGS
    values = {"{model}": model, "{effort}": effort or "low"}
    out = []
    for arg in template:
        if arg in values:
            out.append(values[arg])
        elif arg == "model_reasoning_effort={effort}":
            out.append("model_reasoning_effort=" + (effort or "low"))
        else:
            out.append(arg)
    return tuple(out)


def classify_window(stream):
    """The first and last CLASSIFY_LIMIT characters of one stream, so long noise in one
    stream (or in its middle) does not hide an error line in the other."""
    stream = stream or ""
    if len(stream) <= 2 * CLASSIFY_LIMIT:
        return stream
    return stream[:CLASSIFY_LIMIT] + "\n" + stream[-CLASSIFY_LIMIT:]


def classify_ping_error(provider, stdout, stderr, returncode=None):
    text = (classify_window(stdout) + "\n" + classify_window(stderr)).lower()
    if any(p.search(text) for p in MODEL_ERROR_PATTERNS.get(provider, ())):
        return "model"
    for kind, pattern in ERROR_PATTERNS:
        if pattern.search(text):
            return kind
    return "other"


def ping_cli(provider, scratch, cwd, model, effort):
    home = Path.home()
    executable = cli_path(provider, home)
    if executable is None:
        return {"status": "missing"}
    try:
        with subprocess.Popen([executable, *ping_command(provider, model, effort)],
                              cwd=cwd, env=ping_env(provider, home, scratch),
                              stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, start_new_session=True) as proc:
            try:
                output, errors = proc.communicate(timeout=PING_TIMEOUT)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.communicate()
                return {"status": "failed", "error_kind": "timeout"}
            if proc.returncode == 0 and output.strip():
                return {"status": "success"}
            # Raw output is only classified, never returned or stored.
            kind = classify_ping_error(provider, output.decode("utf-8", "replace"),
                                       errors.decode("utf-8", "replace"), proc.returncode)
            return {"status": "failed", "error_kind": kind}
    except OSError:
        return {"status": "failed", "error_kind": "other"}


def ping_provider(provider, config, scratch, warning=None):
    model, effort, source = resolve_ping_model(provider, config)
    cwd = scratch / provider
    cwd.mkdir(exist_ok=True)
    res = ping_cli(provider, scratch, cwd, model, effort)
    if res["status"] == "missing":
        return {"status": "missing"}
    out = {"status": res["status"], "model": model, "effort": effort, "source": source}
    if res["status"] != "success":
        kind = res.get("error_kind") or "other"
        out["error_kind"] = kind
        out["error"] = ERROR_TEXT.get(kind, ERROR_TEXT["other"])
        if kind == "model":
            listed = ping_candidates(provider, exclude=model)
            out["candidates"] = listed.get("candidates", []) if listed["ok"] else []
            out["candidates_error"] = None if listed["ok"] else listed["error"]
    if warning:
        out["config_warning"] = warning
    return out


def ping(provider=None):
    providers = PING_PROVIDERS if provider is None else (provider,)
    config, warning = load_ping_config()
    with tempfile.TemporaryDirectory(prefix="herdr-usages-ping-") as path:
        scratch = Path(path)
        with ThreadPoolExecutor(max_workers=len(providers)) as pool:
            futures = {name: pool.submit(ping_provider, name, config, scratch, warning) for name in providers}
            return {name: safe_result(future) for name, future in futures.items()}


def safe_result(future):
    """One provider's unexpected error must not drop the other providers' results."""
    try:
        return future.result()
    except Exception:
        return {"status": "failed", "error_kind": "other", "error": ERROR_TEXT["other"]}


# ---- CLI ----

def take_option(args, name):
    """Remove `name value` from args. Return (value, ok)."""
    if name not in args:
        return None, True
    i = args.index(name)
    if i + 1 >= len(args):
        return None, False
    value = args[i + 1]
    del args[i:i + 2]
    return value, True


def dispatch(argv):
    command = argv[0] if argv else ""
    args = list(argv[1:])
    usage = {"claude": claude, "codex": codex, "agy": agy}
    if command in usage:
        return usage[command]()
    if command == "ping":
        if len(args) > 1:
            return fail("잘못된 인자")
        if args and args[0] not in PING_PROVIDERS:
            return fail("알 수 없는 provider")
        return ping(args[0] if args else None)
    if command == "ping-config":
        return ping_config() if not args else fail("잘못된 인자")
    if command == "ping-models":
        exclude, ok = take_option(args, "--exclude")
        if not ok or len(args) != 1:
            return fail("잘못된 인자")
        return ping_models(args[0], exclude=exclude)
    if command == "set-ping-model":
        effort, ok = take_option(args, "--effort")
        if not ok or len(args) != 2:
            return fail("잘못된 인자")
        return set_ping_model(args[0], args[1], effort)
    if command == "reset-ping-model":
        if len(args) != 1:
            return fail("잘못된 인자")
        return reset_ping_model(args[0])
    return fail("알 수 없는 provider")


def main():
    try:
        res = dispatch(sys.argv[1:])
    except Exception:
        res = fail("조회 실패")
    print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()
