"""claude·codex·agy 대화 기록을 색인하고 검색하는 보조 프로그램(표준 라이브러리만, Python 3.9).

모든 하위 명령은 JSON 한 덩어리를 stdout으로 낸다. 원본은 읽기만 한다.
색인 DB: $AGENT_HISTORY_HOME(기본 ~/.local/state/herdr-agent-history)/index.sqlite
"""
import argparse
import datetime
import fcntl
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

SCHEMA = 4  # 4: Claude의 압축 요약문(isCompactSummary)을 색인에서 뺀다
APPS = ("claude", "codex", "agy")
MAX_TEXT = 40000  # 한 발화에서 색인하는 최대 글자 수
HOME = Path.home()


def state_dir():
    return Path(os.environ.get("AGENT_HISTORY_HOME") or HOME / ".local/state/herdr-agent-history")


def source_dirs():
    return {
        "claude": Path(os.environ.get("AGENT_HISTORY_CLAUDE") or HOME / ".claude/projects"),
        "codex": Path(os.environ.get("AGENT_HISTORY_CODEX") or HOME / ".codex/sessions"),
        "codex_db": Path(os.environ.get("AGENT_HISTORY_CODEX_DB") or HOME / ".codex/state_5.sqlite"),
        "agy": Path(os.environ.get("AGENT_HISTORY_AGY") or HOME / ".gemini/antigravity-cli"),
    }


def find_zstd():
    """AGENT_HISTORY_ZSTD가 있으면 그것만 본다(시험용으로 zstd를 없는 것처럼 만들 수 있다)."""
    if "AGENT_HISTORY_ZSTD" in os.environ:
        candidates = [os.environ["AGENT_HISTORY_ZSTD"]]
    else:
        candidates = [shutil.which("zstd"), "/opt/homebrew/bin/zstd", "/usr/local/bin/zstd"]
    for candidate in candidates:
        if candidate and os.access(candidate, os.X_OK):
            return candidate
    return None


# ---------------------------------------------------------------- 시각·글

def to_epoch(value):
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)):
        return float(value) / 1000 if value > 1e11 else float(value)
    text = str(value).strip().replace("Z", "+00:00")
    m = re.match(r"^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(\.\d+)?(.*)$", text)
    if not m:
        return None
    frac = (m.group(3) or "")[:7]
    tz = m.group(4).strip() or "+00:00"
    if not re.match(r"^[+-]\d\d:?\d\d$", tz):
        tz = "+00:00"
    if re.match(r"^[+-]\d{4}$", tz):
        tz = tz[:3] + ":" + tz[3:]
    frac = (frac + "000000")[:7] if frac else ""
    try:
        return datetime.datetime.fromisoformat("%sT%s%s%s" % (m.group(1), m.group(2), frac, tz)).timestamp()
    except ValueError:
        return None


def clip(text):
    return text if len(text) <= MAX_TEXT else text[:MAX_TEXT] + "\n…(이하 생략)"


def one_line(text, width=80):
    text = re.sub(r"^(\s*<[^>]+>\s*)+", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text if len(text) <= width else text[:width - 1] + "…"


SYSTEM_BLOCK = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)
CLAUDE_SKIP = ("<command-name>", "<command-message>", "<command-args>", "<local-command-", "Caveat: The messages below",
               "[Request interrupted", "<task-notification", "<bash-input>", "<bash-stdout>")
CODEX_SKIP = ("# AGENTS.md instructions", "<environment_context>", "<user_instructions>", "<INSTRUCTIONS>",
              "<turn_aborted>", "<subagent_notification>", "<command_sessions>", "<skill>", "<user_shell_command>",
              "<multi_agent", "<permissions", "<collaboration_mode>", "<skills_instructions>", "<apps_instructions>",
              "<system-reminder>", "<plugins_instructions>", "<memory", "<realtime", "<personality")
USER_REQUEST = re.compile(r"<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>", re.S)


# ---------------------------------------------------------------- 파서
# 파서는 (meta, msgs)를 낸다. msgs: (role, ts, text). meta에는 이번에 읽은 줄에서 알아낸 것만 넣는다.

def parse_claude(lines):
    meta, msgs = {}, []
    for raw in lines:
        if b'"user"' not in raw and b'"assistant"' not in raw and b'"ai-title"' not in raw:
            continue
        try:
            d = json.loads(raw)
        except ValueError:
            continue
        kind = d.get("type")
        if kind == "ai-title":
            if d.get("aiTitle"):
                meta["title_ai"] = d["aiTitle"]
            continue
        if kind not in ("user", "assistant") or d.get("isSidechain"):
            continue
        if d.get("cwd") and "cwd" not in meta:
            meta["cwd"] = d["cwd"]
        if d.get("entrypoint") and "auto" not in meta:
            meta["auto"] = 1 if d["entrypoint"] == "sdk-cli" else 0
        if d.get("isMeta") or d.get("isCompactSummary"):  # 압축 요약문은 사용자가 쓴 말이 아니다
            continue
        content = (d.get("message") or {}).get("content")
        blocks = [content] if isinstance(content, str) else [b.get("text") for b in content or []
                                                              if isinstance(b, dict) and b.get("type") == "text"]
        parts = []
        for block in blocks:
            if not isinstance(block, str):
                continue
            if kind == "user":
                block = SYSTEM_BLOCK.sub("", block).strip()
                if not block or block.startswith(CLAUDE_SKIP):
                    continue
            parts.append(block.strip())
        text = "\n\n".join(p for p in parts if p)
        if text:
            msgs.append((kind, to_epoch(d.get("timestamp")), clip(text)))
    return meta, msgs


def parse_codex(lines):
    meta, msgs = {}, []
    for raw in lines:
        if b'"message"' not in raw and b'"session_meta"' not in raw:
            continue
        try:
            d = json.loads(raw)
        except ValueError:
            continue
        payload = d.get("payload") or {}
        if d.get("type") == "session_meta":
            meta["cwd"] = payload.get("cwd") or meta.get("cwd")
            source = payload.get("source")
            meta["auto"] = 1 if (not isinstance(source, str) or source == "exec"
                                 or payload.get("originator") == "codex_exec") else 0
            meta["ts_start"] = to_epoch(payload.get("timestamp"))
            continue
        if d.get("type") != "response_item" or payload.get("type") != "message":
            continue
        role = payload.get("role")
        if role not in ("user", "assistant"):
            continue
        parts = []
        for block in payload.get("content") or []:
            text = block.get("text") if isinstance(block, dict) else None
            if not isinstance(text, str):
                continue
            if role == "user" and text.lstrip().startswith(CODEX_SKIP):
                continue
            parts.append(text.strip())
        text = "\n\n".join(p for p in parts if p)
        if text:
            msgs.append((role, to_epoch(d.get("timestamp")), clip(text)))
    return meta, msgs


def parse_agy(lines):
    meta, msgs = {}, []
    for raw in lines:
        if b"USER_INPUT" not in raw and b"PLANNER_RESPONSE" not in raw:
            continue
        try:
            d = json.loads(raw)
        except ValueError:
            continue
        text = d.get("content")
        if d.get("type") == "USER_INPUT" and isinstance(text, str):
            m = USER_REQUEST.search(text)
            text = (m.group(1) if m else text).strip()
            role = "user"
        elif d.get("type") == "PLANNER_RESPONSE" and isinstance(text, str):
            text, role = text.strip(), "assistant"
        else:
            continue
        if text:
            msgs.append((role, to_epoch(d.get("created_at")), clip(text)))
    return meta, msgs


PARSERS = {"claude": parse_claude, "codex": parse_codex, "agy": parse_agy}


# ---------------------------------------------------------------- DB

def connect(readonly=False):
    directory = state_dir()
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(directory, 0o700)
    os.umask(0o077)
    path = directory / "index.sqlite"
    if readonly and not path.exists():
        return None
    conn = sqlite3.connect(str(path), timeout=30, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    if not readonly:
        init_schema(conn)
    os.chmod(path, 0o600)
    return conn


def init_schema(conn):
    row = None
    try:
        row = conn.execute("SELECT value FROM meta WHERE key='schema'").fetchone()
    except sqlite3.Error:
        pass
    if row is not None and int(row[0]) == SCHEMA:
        return
    if row is not None and int(row[0]) == SCHEMA - 1:
        migrate_claude(conn)
        return
    for name in ("fts", "messages", "files", "sessions", "meta"):
        conn.execute("DROP TABLE IF EXISTS " + name)
    conn.executescript("""
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE sessions(
        rid INTEGER PRIMARY KEY, app TEXT NOT NULL, id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '', title_kind INTEGER NOT NULL DEFAULT 0,
        folder TEXT NOT NULL DEFAULT '', started REAL, updated REAL,
        auto INTEGER NOT NULL DEFAULT 0, missing INTEGER NOT NULL DEFAULT 0,
        msgs INTEGER NOT NULL DEFAULT 0, UNIQUE(app, id));
    CREATE INDEX sessions_updated ON sessions(updated DESC);
    CREATE INDEX sessions_folder ON sessions(folder);
    CREATE TABLE messages(
        id INTEGER PRIMARY KEY, sid INTEGER NOT NULL, seq INTEGER NOT NULL,
        role TEXT NOT NULL, ts REAL, text TEXT NOT NULL);
    CREATE INDEX messages_sid ON messages(sid, seq);
    CREATE VIRTUAL TABLE fts USING fts5(text, content='messages', content_rowid='id', tokenize='trigram');
    CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO fts(rowid, text) VALUES (new.id, new.text); END;
    CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO fts(fts, rowid, text) VALUES ('delete', old.id, old.text); END;
    CREATE TABLE files(
        path TEXT PRIMARY KEY, app TEXT NOT NULL, sess TEXT NOT NULL,
        size INTEGER, mtime_ns INTEGER, offset INTEGER NOT NULL DEFAULT 0, head BLOB);
    """)
    conn.execute("INSERT INTO meta(key, value) VALUES('schema', ?)", (str(SCHEMA),))


def migrate_claude(conn):
    """스키마 3 → 4: 요약문이 섞인 Claude 기록만 지우고 다시 읽게 한다. 원본이 없는(missing) 세션은 다시 읽을 수 없으니 그대로 둔다."""
    conn.execute("BEGIN")
    try:
        for row in conn.execute("SELECT rid, id, missing FROM sessions WHERE app='claude'").fetchall():
            files = conn.execute("SELECT path FROM files WHERE app='claude' AND sess=?", (row["id"],)).fetchall()
            if row["missing"] or not any(os.path.exists(f["path"]) for f in files):
                continue  # 원본이 없다: 보존
            conn.execute("DELETE FROM messages WHERE sid=?", (row["rid"],))
            conn.execute("DELETE FROM sessions WHERE rid=?", (row["rid"],))
            conn.execute("DELETE FROM files WHERE app='claude' AND sess=?", (row["id"],))
        conn.execute("UPDATE meta SET value=? WHERE key='schema'", (str(SCHEMA),))
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def open_external(path):
    """외부 SQLite를 읽기 전용으로 연다. 원본 폴더에 파일을 만들지 않는다."""
    if not path.exists():
        return None
    for suffix in ("?mode=ro", "?immutable=1"):
        try:
            conn = sqlite3.connect("file:%s%s" % (urllib.parse.quote(str(path)), suffix), uri=True, timeout=5)
            conn.row_factory = sqlite3.Row
            conn.execute("SELECT 1 FROM sqlite_master LIMIT 1")
            return conn
        except sqlite3.Error:
            continue
    return None


# ---------------------------------------------------------------- 원본 찾기

UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")


def scan_sources(dirs):
    """(app, session id, path) 목록. 같은 세션의 파일이 여럿이면(다른 폴더에서 이어한 claude, codex의 .jsonl과 .jsonl.zst)
    가장 최근 파일(mtime, 같으면 큰 쪽) 하나만 원본으로 쓴다. 두 번째 값: 존재하는 모든 세션의 (app, id) 집합."""
    found = []
    root = dirs["claude"]
    if root.is_dir():
        for path in root.glob("*/*.jsonl"):
            found.append(("claude", path.stem, path))
    root = dirs["codex"]
    if root.is_dir():
        for path in root.rglob("rollout-*.jsonl*"):
            if path.name.endswith((".jsonl", ".jsonl.zst")):
                ids = UUID.findall(path.name)
                if ids:
                    found.append(("codex", ids[-1], path))
    root = dirs["agy"] / "brain"
    if root.is_dir():
        for path in root.glob("*/.system_generated/logs/transcript.jsonl"):
            found.append(("agy", path.parents[2].name, path))
    best = {}
    for app, sess, path in found:
        try:
            st = path.stat()
        except OSError:
            continue
        rank = (st.st_mtime_ns, st.st_size)
        if (app, sess) not in best or rank > best[(app, sess)][0]:
            best[(app, sess)] = (rank, path)
    return [(app, sess, item[1]) for (app, sess), item in best.items()]


def folder_of_uri(value):
    try:
        uris = json.loads(value) if isinstance(value, str) else value
    except ValueError:
        uris = []
    for uri in uris or []:
        if isinstance(uri, str) and uri.startswith("file://"):
            return urllib.parse.unquote(uri[len("file://"):]).rstrip("/") or "/"
    return ""


def agy_auto(folder, non_top):
    if non_top:
        return 1
    if folder.startswith(("/private/var", "/var/folders", "/tmp", "/private/tmp")):
        return 1
    home = str(HOME)
    return 1 if folder.startswith(home + "/.") else 0


def agy_summaries(dirs):
    conn = open_external(dirs["agy"] / "conversation_summaries.db")
    out = {}
    if conn is None:
        return out
    try:
        for row in conn.execute("SELECT conversation_id, title, preview, workspace_uris, non_top_level, last_modified_time "
                                "FROM conversation_summaries"):
            folder = folder_of_uri(row["workspace_uris"])
            out[row["conversation_id"]] = {
                "title": row["title"] or row["preview"] or "", "folder": folder,
                "auto": agy_auto(folder, int(row["non_top_level"] or 0)),
                "updated": to_epoch(row["last_modified_time"])}
    except sqlite3.Error:
        pass
    finally:
        conn.close()
    return out


def codex_titles(dirs):
    conn = open_external(dirs["codex_db"])
    out = {}
    if conn is None:
        return out
    try:
        for row in conn.execute("SELECT id, title FROM threads WHERE title != ''"):
            out[row["id"]] = row["title"]
    except sqlite3.Error:
        pass
    finally:
        conn.close()
    return out


# ---------------------------------------------------------------- 색인

class Indexer:
    def __init__(self, conn, dirs):
        self.conn = conn
        self.dirs = dirs
        self.zstd = find_zstd()
        self.zst_skipped = 0
        self.changed = 0
        self.errors = []

    def read_lines(self, app, path, row):
        """(줄 목록, 새 offset, 처음부터 읽는지). 덜 써진 마지막 줄은 다음으로 미룬다."""
        stat = path.stat()
        if path.name.endswith(".zst"):
            if not self.zstd:
                self.zst_skipped += 1
                return None
            try:
                data = subprocess.run([self.zstd, "-dc", str(path)], capture_output=True, timeout=120, check=True).stdout
            except (OSError, subprocess.SubprocessError) as error:
                self.errors.append("%s: %s" % (path.name, error))
                return None
            return data.splitlines(), len(data), True
        with open(str(path), "rb") as handle:
            full = True
            offset = 0
            if row is not None and stat.st_size >= row["offset"] and row["head"] is not None:
                keep = bytes(row["head"])  # 저장한 위치 바로 앞 바이트가 그대로면 이어 쓴 파일이다
                handle.seek(row["offset"] - len(keep))
                if handle.read(len(keep)) == keep:
                    offset, full = row["offset"], False
            handle.seek(offset)
            data = handle.read()
        cut = data.rfind(b"\n") + 1
        rest = data[cut:]
        if rest.strip():
            try:
                json.loads(rest)
                cut = len(data)  # 줄바꿈 없이 끝났지만 온전한 마지막 줄
            except ValueError:
                pass
        return data[:cut].splitlines(), offset + cut, full

    def process(self, app, sess, path):
        try:
            stat = path.stat()
        except OSError:
            return
        row = self.conn.execute("SELECT * FROM files WHERE path=?", (str(path),)).fetchone()
        if row is not None and row["size"] == stat.st_size and row["mtime_ns"] == stat.st_mtime_ns:
            return
        result = self.read_lines(app, path, row)
        if result is None:
            return
        lines, offset, full = result
        meta, msgs = PARSERS[app](lines)
        head = b""
        if not path.name.endswith(".zst"):
            with open(str(path), "rb") as handle:
                keep = min(256, offset)
                handle.seek(offset - keep)
                head = handle.read(keep)
        conn = self.conn
        conn.execute("BEGIN")
        try:
            session = conn.execute("SELECT * FROM sessions WHERE app=? AND id=?", (app, sess)).fetchone()
            if full and session is not None:
                conn.execute("DELETE FROM messages WHERE sid=?", (session["rid"],))
                conn.execute("UPDATE sessions SET msgs=0, started=NULL, updated=NULL, folder='', "
                             "title=CASE WHEN title_kind=2 THEN title ELSE '' END, "
                             "title_kind=CASE WHEN title_kind=2 THEN 2 ELSE 0 END WHERE rid=?", (session["rid"],))
                session = conn.execute("SELECT * FROM sessions WHERE rid=?", (session["rid"],)).fetchone()
            if msgs and session is None:
                conn.execute("INSERT INTO sessions(app, id, folder, started, updated) VALUES(?,?,?,?,?)",
                             (app, sess, "", None, None))
                session = conn.execute("SELECT * FROM sessions WHERE app=? AND id=?", (app, sess)).fetchone()
            if session is not None:
                self.store(session, app, meta, msgs, stat, full)
            conn.execute("INSERT OR REPLACE INTO files(path, app, sess, size, mtime_ns, offset, head) VALUES(?,?,?,?,?,?,?)",
                         (str(path), app, sess, stat.st_size, stat.st_mtime_ns, offset, head))
            conn.execute("COMMIT")
            self.changed += 1
        except BaseException:
            conn.execute("ROLLBACK")
            raise

    def store(self, session, app, meta, msgs, stat, full):
        conn = self.conn
        rid = session["rid"]
        seq = conn.execute("SELECT COALESCE(MAX(seq), -1) + 1 FROM messages WHERE sid=?", (rid,)).fetchone()[0]
        merged = []
        for role, ts, text in msgs:  # 같은 쪽 발화가 이어지면 하나로 합친다
            if merged and merged[-1][0] == role:
                merged[-1] = (role, merged[-1][1], clip(merged[-1][2] + "\n\n" + text))
            else:
                merged.append((role, ts, text))
        first_user = None
        for role, ts, text in merged:
            conn.execute("INSERT INTO messages(sid, seq, role, ts, text) VALUES(?,?,?,?,?)", (rid, seq, role, ts, text))
            seq += 1
            if role == "user" and first_user is None:
                first_user = text
        stamps = [ts for _, ts, _ in merged if ts]
        started = min(stamps) if stamps else None
        updated = max(stamps) if stamps else None
        if started is None:
            started = meta.get("ts_start")
        row = conn.execute("SELECT * FROM sessions WHERE rid=?", (rid,)).fetchone()
        values = {
            "started": min([v for v in (row["started"], started) if v] or [None]) if (row["started"] or started) else None,
            "updated": max([v for v in (row["updated"], updated) if v] or [stat.st_mtime]),
            "msgs": seq, "missing": 0,
            "folder": (row["folder"] or (meta.get("cwd") or "").rstrip("/") or ""),
            "auto": meta["auto"] if "auto" in meta else row["auto"],
            "title": row["title"], "title_kind": row["title_kind"],
        }
        if meta.get("title_ai"):
            values["title"], values["title_kind"] = one_line(meta["title_ai"], 120), 2
        elif values["title_kind"] == 0 and first_user:
            values["title"], values["title_kind"] = one_line(first_user, 120), 1
        conn.execute("UPDATE sessions SET started=:started, updated=:updated, msgs=:msgs, missing=:missing, folder=:folder, "
                     "auto=:auto, title=:title, title_kind=:title_kind WHERE rid=:rid", dict(values, rid=rid))

    def refresh_metadata(self):
        """제공자가 따로 적어 둔 제목·폴더·자동 실행 여부를 이미 색인된 세션에 반영한다."""
        conn = self.conn
        conn.execute("BEGIN")
        for sess, info in agy_summaries(self.dirs).items():
            row = conn.execute("SELECT rid, title_kind FROM sessions WHERE app='agy' AND id=?", (sess,)).fetchone()
            if row is None:
                continue
            args = {"rid": row["rid"], "folder": info["folder"], "auto": info["auto"]}
            sql = "UPDATE sessions SET folder=:folder, auto=:auto"
            if info["title"]:
                sql += ", title=:title, title_kind=2"
                args["title"] = one_line(info["title"], 120)
            conn.execute(sql + " WHERE rid=:rid", args)
        for sess, title in codex_titles(self.dirs).items():
            conn.execute("UPDATE sessions SET title=?, title_kind=2 WHERE app='codex' AND id=?", (one_line(title, 120), sess))
        conn.execute("COMMIT")

    def mark_missing(self, alive):
        """원본이 하나도 없는 세션만 missing. alive: 지금 원본이 있는 (app, id) 집합."""
        conn = self.conn
        conn.execute("BEGIN")
        for row in conn.execute("SELECT rid, app, id, missing FROM sessions").fetchall():
            gone = 0 if (row["app"], row["id"]) in alive else 1
            if gone != row["missing"]:
                conn.execute("UPDATE sessions SET missing=? WHERE rid=?", (gone, row["rid"]))
        conn.execute("COMMIT")


def cmd_index(args):
    started = time.time()
    state_dir().mkdir(mode=0o700, parents=True, exist_ok=True)
    lock = os.open(str(state_dir() / "index.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return {"ok": True, "busy": True}
    try:
        if args.rebuild:
            for name in ("index.sqlite", "index.sqlite-wal", "index.sqlite-shm"):
                try:
                    (state_dir() / name).unlink()
                except OSError:
                    pass
        conn = connect()
        dirs = source_dirs()
        indexer = Indexer(conn, dirs)
        sources = scan_sources(dirs)
        chosen = {str(path) for _, _, path in sources}
        stale = [r[0] for r in conn.execute("SELECT path FROM files").fetchall() if r[0] not in chosen and os.path.exists(r[0])]
        if stale:  # 원본에서 밀려난 파일의 기록은 지운다(다시 원본이 되면 처음부터 읽는다)
            conn.execute("BEGIN")
            conn.executemany("DELETE FROM files WHERE path=?", [(p,) for p in stale])
            conn.execute("COMMIT")
        for app, sess, path in sorted(sources, key=lambda s: (s[0], str(s[2]))):
            try:
                indexer.process(app, sess, path)
            except (OSError, sqlite3.Error) as error:
                indexer.errors.append("%s: %s" % (path.name, error))
        indexer.refresh_metadata()
        indexer.mark_missing({(a, i) for a, i, _ in sources})
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('indexed_at', ?)", (str(time.time()),))
        conn.execute("INSERT OR REPLACE INTO meta(key, value) VALUES('zst_skipped', ?)", (str(indexer.zst_skipped),))
        conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
        return {"ok": True, "busy": False, "files": len(sources), "changed": indexer.changed,
                "zst_skipped": indexer.zst_skipped, "errors": indexer.errors[:5],
                "seconds": round(time.time() - started, 2)}
    finally:
        os.close(lock)


# ---------------------------------------------------------------- 검색

def like_escape(term):
    return "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def under(folder_sql, folder):
    """folder_sql 열이 folder와 같거나 그 아래인 조건과 값. 홈 폴더는 정확히 같을 때만."""
    folder = folder.rstrip("/") or "/"
    if folder == str(HOME) or folder == "/":
        return "%s = ?" % folder_sql, [folder]
    return "(%s = ? OR %s LIKE ? ESCAPE '\\')" % (folder_sql, folder_sql), [folder, like_escape(folder + "/")[1:]]


def build_where(query, apps, space_folder, excludes, include_auto, after=None, before=None, paths=None, spans=None, exclude_sessions=()):
    where, params = [], []
    if after is not None:
        where.append("s.updated >= ?")
        params.append(after)
    if before is not None:
        where.append("s.updated < ?")
        params.append(before)
    if spans:  # 날짜 태그가 풀린 기간들 "lo,hi"(초, 한쪽은 비어도 됨): 하나라도 맞으면 된다. lo 이상, hi 미만
        conds = []
        for span in spans:
            lo, _, hi = span.partition(",")
            parts = []
            if lo:
                parts.append("s.updated >= ?")
                params.append(float(lo))
            if hi:
                parts.append("s.updated < ?")
                params.append(float(hi))
            conds.append("(" + " AND ".join(parts or ["1"]) + ")")
        where.append("(" + " OR ".join(conds) + ")")
    if paths:  # path 태그: 홈도 하위 폴더까지 (명시했으므로). 경로로 시작하지 않는 값은 포함 검색
        conds = []
        for value in paths:
            if value.startswith("/"):
                folder = value.rstrip("/") or "/"
                conds.append("(s.folder = ? OR s.folder LIKE ? ESCAPE '\\')")
                params += [folder, like_escape(folder.rstrip("/") + "/")[1:]]
            else:
                conds.append("s.folder LIKE ? ESCAPE '\\'")
                params.append(like_escape(value))
        where.append("(" + " OR ".join(conds) + ")")
    if exclude_sessions:
        pairs = []
        for key in exclude_sessions:
            app, _, sid = key.partition(":")
            if app not in APPS or not sid:
                raise ValueError("잘못된 세션: " + key)
            pairs.append("(?, ?)")
            params.extend([app, sid])
        where.append("(s.app, s.id) NOT IN (VALUES " + ", ".join(pairs) + ")")
    if not include_auto:
        where.append("s.auto = 0")
    if apps:
        where.append("s.app IN (%s)" % ",".join("?" * len(apps)))
        params += apps
    if isinstance(space_folder, str):
        space_folder = [space_folder]
    if space_folder:
        conds = []
        for folder in space_folder:  # Space의 폴더 둘(folder, 첫 터미널의 현재 폴더) 중 하나면 된다
            cond, values = under("s.folder", folder)
            conds.append(cond)
            params += values
        where.append("(" + " OR ".join(conds) + ")")
        for other in excludes or []:
            cond, values = under("s.folder", other)
            where.append("NOT " + cond)
            params += values
    terms = list(dict.fromkeys((query or "").split()))
    for term in terms:
        like = like_escape(term)
        if len(term) >= 3:
            body = ("s.rid IN (SELECT m.sid FROM messages m WHERE m.id IN (SELECT rowid FROM fts WHERE fts MATCH ?))")
            match = '"' + term.replace('"', '""') + '"'
        else:
            body = "s.rid IN (SELECT sid FROM messages WHERE text LIKE ? ESCAPE '\\')"
            match = like
        where.append("(s.title LIKE ? ESCAPE '\\' OR s.folder LIKE ? ESCAPE '\\' OR %s)" % body)
        params += [like, like, match]
    return (" WHERE " + " AND ".join(where)) if where else "", params, terms


def excerpt(text, terms, width=140):
    flat = text.replace("\n", " ")
    low = flat.lower()
    hits = [low.find(t.lower()) for t in terms]
    hits = [h for h in hits if h >= 0]
    if not hits:
        return None
    start = max(0, min(hits) - 9)  # 좁은 목록에서도 일치한 글자가 보이게 앞은 조금만
    piece = flat[start:start + width]
    prefix = "…" if start else ""
    marks = []
    plow = piece.lower()
    for term in terms:
        pos = plow.find(term.lower())
        while pos >= 0:
            marks.append([len(prefix) + pos, len(prefix) + pos + len(term)])
            pos = plow.find(term.lower(), pos + max(1, len(term)))
    return {"text": prefix + piece + ("…" if start + width < len(flat) else ""), "marks": sorted(marks)}


def session_json(row):
    return {"app": row["app"], "id": row["id"], "title": row["title"], "folder": row["folder"],
            "updated": row["updated"], "started": row["started"], "auto": bool(row["auto"]),
            "missing": bool(row["missing"]), "msgs": row["msgs"]}


def find_match(conn, rid, terms):
    """세션 안에서 검색어가 처음 나오는 발화: (seq, 발췌)."""
    for term in terms:
        row = conn.execute("SELECT seq, text FROM messages WHERE sid=? AND instr(lower(text), ?) > 0 ORDER BY seq LIMIT 1",
                           (rid, term.lower())).fetchone()
        if row is not None:
            return row["seq"], excerpt(row["text"], terms)
    return None, None


def run_search(query, apps, space_folder, excludes, include_auto, offset, limit, after=None, before=None, paths=None, spans=None, exclude_sessions=()):
    conn = connect(readonly=True)
    if conn is None:
        return {"ok": True, "sessions": [], "total": 0, "more": False}
    where, params, terms = build_where(query, apps, space_folder, excludes, include_auto, after, before, paths, spans, exclude_sessions)
    total = conn.execute("SELECT COUNT(*) FROM sessions s" + where, params).fetchone()[0]
    rows = conn.execute("SELECT s.* FROM sessions s" + where + " ORDER BY s.updated DESC, s.rid DESC LIMIT ? OFFSET ?",
                        params + [limit, offset]).fetchall()
    out = []
    for row in rows:
        item = session_json(row)
        if terms:
            item["match_seq"], item["excerpt"] = find_match(conn, row["rid"], terms)
        out.append(item)
    return {"ok": True, "sessions": out, "total": total, "more": offset + len(out) < total, "terms": terms}


def cmd_search(args):
    return run_search(args.query, split_apps(args.app), args.space_folder, args.exclude_folder, args.include_auto,
                      args.offset, args.limit, args.after, args.before, args.path, args.span)


def cmd_list(args):
    filters = ("", split_apps(args.app), args.folder, args.exclude_folder, args.include_auto)
    result = run_search(*filters, args.offset, args.limit, exclude_sessions=args.exclude_session)
    if args.exclude_session and result["total"] == 0:
        result["all_hidden"] = run_search(*filters, 0, 0)["total"] > 0
    return result


def split_apps(values):
    apps = []
    for value in values or []:
        apps += [v for v in value.split(",") if v]
    bad = [a for a in apps if a not in APPS]
    if bad:
        raise ValueError("알 수 없는 앱: " + ",".join(bad))
    return apps


def cmd_show(args):
    conn = connect(readonly=True)
    row = conn.execute("SELECT * FROM sessions WHERE app=? AND id=?", (args.app, args.id)).fetchone() if conn else None
    if row is None:
        return {"ok": False, "error": "색인에 없는 대화입니다."}
    terms = list(dict.fromkeys((args.query or "").split()))
    first = None
    for term in terms:
        found = conn.execute("SELECT MIN(seq) FROM messages WHERE sid=? AND instr(lower(text), ?) > 0",
                             (row["rid"], term.lower())).fetchone()[0]
        if found is not None and (first is None or found < first):
            first = found
    offset = args.offset
    total_all = conn.execute("SELECT COUNT(*) FROM messages WHERE sid=?", (row["rid"],)).fetchone()[0]
    if offset is None:
        if first is not None:
            offset = max(0, first - 2)
        else:  # 검색어가 없거나 일치가 없으면 마지막 묶음: 어디까지 했는지가 먼저 보여야 한다
            offset = max(0, total_all - args.limit)
    rows = conn.execute("SELECT seq, role, ts, text FROM messages WHERE sid=? AND seq >= ? ORDER BY seq LIMIT ?",
                        (row["rid"], offset, args.limit)).fetchall()
    total = conn.execute("SELECT COUNT(*) FROM messages WHERE sid=?", (row["rid"],)).fetchone()[0]
    return {"ok": True, "session": session_json(row), "offset": offset, "total": total, "first_match": first,
            "messages": [{"seq": r["seq"], "role": r["role"], "ts": r["ts"], "text": r["text"]} for r in rows]}


def cmd_resume_info(args):
    conn = connect(readonly=True)
    row = conn.execute("SELECT * FROM sessions WHERE app=? AND id=?", (args.app, args.id)).fetchone() if conn else None
    if row is None:
        return {"ok": False, "error": "색인에 없는 대화입니다."}
    sid = args.id
    argv = {"claude": ["claude", "--resume", sid], "codex": ["codex", "resume", sid],
            "agy": ["agy", "--conversation", sid]}[args.app]
    fork = {"claude": ["claude", "--resume", sid, "--fork-session"], "codex": ["codex", "fork", sid], "agy": None}[args.app]
    folder = row["folder"]
    exists = bool(folder) and os.path.isdir(folder)
    reason = None
    if row["missing"]:
        reason = "원본 대화 파일이 지워져 이어할 수 없습니다. 기록만 읽을 수 있습니다."
    return {"ok": True, "app": args.app, "id": sid, "folder": folder, "folder_exists": exists,
            "resumable": reason is None, "reason": reason, "argv": argv, "fork_argv": fork}


def cmd_status(args):
    conn = connect(readonly=True)
    out = {"ok": True, "apps": {a: {"sessions": 0, "messages": 0} for a in APPS}, "db_bytes": 0,
           "indexed_at": None, "zst_skipped": 0, "indexing": False, "zstd": bool(find_zstd())}
    lock = state_dir() / "index.lock"
    if lock.exists():
        fd = os.open(str(lock), os.O_RDWR)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.flock(fd, fcntl.LOCK_UN)
        except OSError:
            out["indexing"] = True
        finally:
            os.close(fd)
    if conn is not None:
        for row in conn.execute("SELECT app, COUNT(*) n, SUM(msgs) m, SUM(auto) a, SUM(missing) x FROM sessions GROUP BY app"):
            out["apps"][row["app"]] = {"sessions": row["n"], "messages": row["m"] or 0, "auto": row["a"] or 0, "missing": row["x"] or 0}
        meta = dict(conn.execute("SELECT key, value FROM meta").fetchall())
        out["indexed_at"] = float(meta["indexed_at"]) if "indexed_at" in meta else None
        out["zst_skipped"] = int(meta.get("zst_skipped", 0))
        out["db_bytes"] = sum(p.stat().st_size for p in state_dir().glob("index.sqlite*"))
    return out


def main(argv):
    parser = argparse.ArgumentParser(prog="agent-history")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("index")
    p.add_argument("--rebuild", action="store_true")
    p.set_defaults(fn=cmd_index)
    p = sub.add_parser("list")
    p.add_argument("--folder", action="append")
    p.add_argument("--exclude-session", action="append", default=[])
    p.add_argument("--exclude-folder", action="append", default=[])
    p.add_argument("--app", action="append")
    p.add_argument("--limit", type=int, default=5)
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--include-auto", action="store_true")
    p.set_defaults(fn=cmd_list)
    p = sub.add_parser("search")
    p.add_argument("query", nargs="?", default="")
    p.add_argument("--app", action="append")
    p.add_argument("--space-folder", action="append")
    p.add_argument("--exclude-folder", action="append", default=[])
    p.add_argument("--offset", type=int, default=0)
    p.add_argument("--limit", type=int, default=50)
    p.add_argument("--include-auto", action="store_true")
    p.add_argument("--after", type=float)   # updated >= (epoch 초)
    p.add_argument("--before", type=float)  # updated < (epoch 초)
    p.add_argument("--span", action="append")  # "lo,hi" epoch 초(lo 이상, hi 미만, 한쪽은 비어도 됨). 여러 개는 OR
    p.add_argument("--path", action="append")  # 폴더(/로 시작: 그 폴더와 하위) 또는 포함할 글자. 여러 개는 OR
    p.set_defaults(fn=cmd_search)
    p = sub.add_parser("show")
    p.add_argument("app", choices=APPS)
    p.add_argument("id")
    p.add_argument("--query", default="")
    p.add_argument("--offset", type=int)
    p.add_argument("--limit", type=int, default=40)
    p.set_defaults(fn=cmd_show)
    p = sub.add_parser("resume-info")
    p.add_argument("app", choices=APPS)
    p.add_argument("id")
    p.set_defaults(fn=cmd_resume_info)
    p = sub.add_parser("status")
    p.set_defaults(fn=cmd_status)
    args = parser.parse_args(argv)
    try:
        result = args.fn(args)
        code = 0
    except Exception as error:  # 하위 명령의 오류는 JSON으로 알린다
        result, code = {"ok": False, "error": "%s: %s" % (type(error).__name__, error)}, 1
    sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
    return code
