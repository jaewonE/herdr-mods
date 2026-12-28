"""agent-history 보조 프로그램 시험. 픽스처는 모두 지어낸 내용이다. 실행: /usr/bin/python3 -m unittest discover -s tests"""
import json
import os
import shutil
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path

BIN = Path(__file__).resolve().parent.parent / "src/agent-history/bin/agent-history"
ZSTD = shutil.which("zstd") or "/opt/homebrew/bin/zstd"
U = lambda n: "00000000-0000-4000-8000-%012d" % n  # noqa: E731


def jl(path, rows, newline=True):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = "\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + ("\n" if newline else "")
    path.write_text(text, encoding="utf-8")


def claude_rows(sid, cwd, entry, user, answer, title=None, ts="2026-12-01T10:00:00.000Z"):
    rows = [{"type": "user", "isMeta": True, "cwd": cwd, "entrypoint": entry, "sessionId": sid, "timestamp": ts,
             "message": {"role": "user", "content": "<system-reminder>가짜 주입문</system-reminder>"}},
            {"type": "user", "cwd": cwd, "entrypoint": entry, "sessionId": sid, "timestamp": ts,
             "message": {"role": "user", "content": "<system-reminder>x</system-reminder>" + user}},
            {"type": "user", "cwd": cwd, "sessionId": sid, "timestamp": ts, "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "t", "content": "도구출력은색인금지"}]}},
            {"type": "assistant", "cwd": cwd, "sessionId": sid, "timestamp": "2026-12-01T10:00:05.000Z", "message": {
                "role": "assistant", "content": [{"type": "thinking", "thinking": "생각은색인금지"},
                                                 {"type": "text", "text": answer}]}},
            {"type": "user", "cwd": cwd, "sessionId": sid, "isSidechain": True, "message": {"role": "user", "content": "사이드체인금지"}},
            {"type": "user", "cwd": cwd, "sessionId": sid, "timestamp": ts, "message": {
                "role": "user", "content": "<command-name>/clear</command-name>"}}]
    if title:
        rows.append({"type": "ai-title", "aiTitle": title, "sessionId": sid})
    return rows


class Env:
    def __init__(self):
        self.root = Path(tempfile.mkdtemp(prefix="ah-test-"))
        self.env = dict(os.environ, AGENT_HISTORY_HOME=str(self.root / "state"), AGENT_HISTORY_CLAUDE=str(self.root / "claude"),
                        AGENT_HISTORY_CODEX=str(self.root / "codex"), AGENT_HISTORY_CODEX_DB=str(self.root / "codex.sqlite"),
                        AGENT_HISTORY_AGY=str(self.root / "agy"), AGENT_HISTORY_ZSTD=ZSTD)

    def run(self, *args, env=None):
        out = subprocess.run(["/usr/bin/python3", str(BIN)] + list(args), capture_output=True, text=True,
                             env=dict(self.env, **(env or {})))
        return json.loads(out.stdout)

    def search(self, query="", *args):
        return self.run("search", *args, "--", query) if query else self.run("search", *args)

    def ids(self, result):
        return sorted(s["id"] for s in result["sessions"])

    def claude(self, n, cwd, entry, user, answer, title=None):
        jl(self.root / "claude" / "-p" / (U(n) + ".jsonl"), claude_rows(U(n), cwd, entry, user, answer, title))

    def codex(self, n, cwd, source, user, answer, compress=False, originator="codex-tui", day="01"):
        rows = [{"type": "session_meta", "payload": {"id": U(n), "cwd": cwd, "source": source, "originator": originator,
                                                     "timestamp": "2026-12-02T01:00:00Z"}},
                {"type": "response_item", "timestamp": "2026-12-02T01:00:01Z", "payload": {
                    "type": "message", "role": "developer", "content": [{"type": "input_text", "text": "개발자지침금지"}]}},
                {"type": "response_item", "timestamp": "2026-12-02T01:00:02Z", "payload": {
                    "type": "message", "role": "user", "content": [
                        {"type": "input_text", "text": "# AGENTS.md instructions for /x\n주입문금지"},
                        {"type": "input_text", "text": "<environment_context><cwd>/x</cwd></environment_context>"}]}},
                {"type": "response_item", "timestamp": "2026-12-02T01:00:03Z", "payload": {
                    "type": "message", "role": "user", "content": [{"type": "input_text", "text": user}]}},
                {"type": "response_item", "timestamp": "2026-12-02T01:00:04Z", "payload": {
                    "type": "message", "role": "assistant", "content": [{"type": "output_text", "text": answer}]}}]
        path = self.root / "codex/2026/12" / day / ("rollout-2026-12-02T10-00-00-%s.jsonl" % U(n))
        jl(path, rows)
        if compress:
            subprocess.run([ZSTD, "-q", "--rm", str(path)], check=True)
        return path

    def agy(self, n, folder, user, answer, title="", non_top=0):
        rows = [{"step_index": 0, "type": "USER_INPUT", "created_at": "2026-12-03T01:00:00Z",
                 "content": "<USER_REQUEST>\n%s\n</USER_REQUEST>" % user},
                {"step_index": 1, "type": "PLANNER_RESPONSE", "created_at": "2026-12-03T01:00:02Z", "thinking": "생각금지",
                 "tool_calls": [{"name": "x"}]},
                {"step_index": 2, "type": "GENERIC", "content": "도구출력금지"},
                {"step_index": 3, "type": "PLANNER_RESPONSE", "created_at": "2026-12-03T01:00:09Z", "content": answer}]
        jl(self.root / "agy/brain" / U(n) / ".system_generated/logs/transcript.jsonl", rows)
        db = self.root / "agy/conversation_summaries.db"
        conn = sqlite3.connect(str(db))
        conn.execute("CREATE TABLE IF NOT EXISTS conversation_summaries(conversation_id text PRIMARY KEY, title text, preview text,"
                     " workspace_uris text, non_top_level integer, last_modified_time text)")
        uri = "file://" + folder.replace(" ", "%20") if folder else ""
        conn.execute("INSERT OR REPLACE INTO conversation_summaries VALUES(?,?,?,?,?,?)",
                     (U(n), title, "", json.dumps([uri] if uri else []), non_top, "2026-12-03 01:00:09+00:00"))
        conn.commit()
        conn.close()

    def codex_db(self, n, title):
        conn = sqlite3.connect(str(self.root / "codex.sqlite"))
        conn.execute("CREATE TABLE IF NOT EXISTS threads(id text PRIMARY KEY, title text)")
        conn.execute("INSERT OR REPLACE INTO threads VALUES(?,?)", (U(n), title))
        conn.commit()
        conn.close()

    def cleanup(self):
        shutil.rmtree(self.root, ignore_errors=True)


class Base(unittest.TestCase):
    def setUp(self):
        self.e = Env()
        self.addCleanup(self.e.cleanup)


class Parsers(Base):
    def test_three_apps_and_filtering(self):
        e = self.e
        e.claude(1, "/w/alpha", "cli", "첫번째 질문 사과", "첫번째 답변 바나나", title="클로드 제목")
        e.codex(2, "/w/alpha", "cli", "코덱스 질문 포도", "코덱스 답변 귤")
        e.codex_db(2, "코덱스 제목")
        e.agy(3, "/w/alpha", "제미나이 질문 수박", "제미나이 답변 참외", title="에이지 제목")
        self.assertTrue(e.run("index")["ok"])
        st = e.run("status")
        for app in ("claude", "codex", "agy"):
            self.assertEqual(st["apps"][app]["sessions"], 1, app)
        r = e.search("")
        titles = {s["app"]: s["title"] for s in r["sessions"]}
        self.assertEqual(titles, {"claude": "클로드 제목", "codex": "코덱스 제목", "agy": "에이지 제목"})
        for word, app in (("사과", "claude"), ("귤", "codex"), ("참외", "agy")):
            hit = e.search(word)
            self.assertEqual([s["app"] for s in hit["sessions"]], [app], word)
            self.assertIn(word, hit["sessions"][0]["excerpt"]["text"])
        for banned in ("가짜 주입문", "도구출력", "생각", "사이드체인", "주입문금지", "개발자지침", "command-name", "AGENTS.md"):
            self.assertEqual(e.search(banned)["total"], 0, banned)
        shown = e.run("show", "claude", U(1))
        self.assertEqual([m["role"] for m in shown["messages"]], ["user", "assistant"])
        self.assertEqual(shown["messages"][0]["text"], "첫번째 질문 사과")

    def test_title_from_first_user_message(self):
        self.e.claude(1, "/w/a", "cli", "<hc from=\"t1\">제목이될 첫 발화입니다", "답")
        self.e.run("index")
        self.assertEqual(self.e.search("")["sessions"][0]["title"], "제목이될 첫 발화입니다")

    def test_agy_folder_is_percent_decoded(self):
        self.e.agy(1, "/w/My Folder", "질문", "답")
        self.e.run("index")
        self.assertEqual(self.e.search("")["sessions"][0]["folder"], "/w/My Folder")


class Compressed(Base):
    def test_zst_rollout(self):
        self.e.codex(1, "/w/a", "cli", "압축된 대화 감자", "답", compress=True)
        r = self.e.run("index")
        self.assertEqual(r["zst_skipped"], 0)
        self.assertEqual(self.e.search("감자")["total"], 1)

    def test_zst_skipped_without_zstd(self):
        self.e.codex(1, "/w/a", "cli", "압축된 대화 감자", "답", compress=True)
        r = self.e.run("index", env={"AGENT_HISTORY_ZSTD": "/nonexistent"})
        self.assertEqual(r["zst_skipped"], 1)
        st = self.e.run("status", env={"AGENT_HISTORY_ZSTD": "/nonexistent"})
        self.assertEqual(st["zst_skipped"], 1)
        self.assertFalse(st["zstd"])
        self.assertEqual(self.e.run("index")["zst_skipped"], 0)  # zstd가 생기면 다음 색인에서 읽는다
        self.assertEqual(self.e.search("감자")["total"], 1)

    def test_codex_file_compressed_later_keeps_one_session(self):
        path = self.e.codex(1, "/w/a", "cli", "나중에 압축 고구마", "답")
        self.e.run("index")
        subprocess.run([ZSTD, "-q", "--rm", str(path)], check=True)
        self.e.run("index")
        st = self.e.run("status")
        self.assertEqual(st["apps"]["codex"]["sessions"], 1)
        self.assertEqual(st["apps"]["codex"]["missing"], 0)
        self.assertEqual(self.e.search("고구마")["total"], 1)


class Incremental(Base):
    def test_append_and_partial_line(self):
        e = self.e
        path = e.root / "claude/-p" / (U(1) + ".jsonl")
        rows = claude_rows(U(1), "/w/a", "cli", "처음 질문 하나", "처음 답 하나")
        jl(path, rows)
        self.assertEqual(e.run("index")["changed"], 1)
        self.assertEqual(e.run("index")["changed"], 0)
        extra = {"type": "user", "cwd": "/w/a", "sessionId": U(1), "timestamp": "2026-12-01T11:00:00Z",
                 "message": {"role": "user", "content": "이어 쓴 질문 둘"}}
        line = json.dumps(extra, ensure_ascii=False)
        with open(str(path), "a", encoding="utf-8") as out:
            out.write(line[:len(line) // 2])  # 덜 써진 줄
        e.run("index")
        self.assertEqual(e.search("이어 쓴 질문")["total"], 0)
        with open(str(path), "a", encoding="utf-8") as out:
            out.write(line[len(line) // 2:] + "\n")
        e.run("index")
        self.assertEqual(e.search("이어 쓴 질문")["total"], 1)
        shown = e.run("show", "claude", U(1))
        self.assertEqual([m["seq"] for m in shown["messages"]], [0, 1, 2])
        self.assertEqual(e.run("status")["apps"]["claude"]["messages"], 3)

    def test_rewritten_file_is_reindexed_without_duplicates(self):
        e = self.e
        e.claude(1, "/w/a", "cli", "바뀌기 전 질문", "답")
        e.run("index")
        e.claude(1, "/w/a", "cli", "바뀐 뒤 질문입니다 길게 길게", "답변")
        e.run("index")
        self.assertEqual(e.search("바뀌기 전")["total"], 0)
        self.assertEqual(e.search("바뀐 뒤")["total"], 1)
        self.assertEqual(e.run("status")["apps"]["claude"]["messages"], 2)

    def test_ai_title_arriving_later(self):
        e = self.e
        e.claude(1, "/w/a", "cli", "질문입니다", "답")
        e.run("index")
        self.assertEqual(e.search("")["sessions"][0]["title"], "질문입니다")
        e.claude(1, "/w/a", "cli", "질문입니다", "답", title="나중에 생긴 제목")
        e.run("index")
        self.assertEqual(e.search("")["sessions"][0]["title"], "나중에 생긴 제목")


class Queries(Base):
    def setUp(self):
        super().setUp()
        e = self.e
        e.claude(1, "/w/a", "cli", "메뉴 모드 설계 이야기", "답입니다")
        e.claude(2, "/w/a", "cli", "사과 파이 만들기", "굽는 법 설명, 사과와 설탕")
        e.claude(3, "/w/a", "cli", "100% 확률 a_b 파일 --force 옵션", "별표 * 와 \"따옴표\" 처리")
        e.claude(4, "/w/a", "cli", "메뉴판 번역", "ab 라는 짧은 말")
        e.run("index")

    def test_two_char_korean_uses_like(self):
        self.assertEqual(self.e.ids(self.e.search("메뉴")), [U(1), U(4)])
        self.assertEqual(self.e.ids(self.e.search("ab")), [U(4)])

    def test_multiple_words_are_and_within_a_session(self):
        self.assertEqual(self.e.ids(self.e.search("사과 설탕")), [U(2)])
        self.assertEqual(self.e.ids(self.e.search("사과 모드")), [])
        self.assertEqual(self.e.ids(self.e.search("메뉴 설계")), [U(1)])  # 두 글자 + 세 글자(LIKE와 FTS 혼합)

    def test_special_characters_are_literal(self):
        for q, want in (("100%", [U(3)]), ("a_b", [U(3)]), ("--force", [U(3)]), ("*", [U(3)]), ('"따옴표"', [U(3)]),
                        ("%", [U(3)]), ("_", [U(3)]), ("사과*", [])):
            self.assertEqual(self.e.ids(self.e.search(q)), want, q)

    def test_excerpt_marks(self):
        hit = self.e.search("설탕")["sessions"][0]
        text, (start, end) = hit["excerpt"]["text"], hit["excerpt"]["marks"][0]
        self.assertEqual(text[start:end], "설탕")
        self.assertEqual(hit["match_seq"], 1)

    def test_show_jumps_to_first_match(self):
        shown = self.e.run("show", "claude", U(2), "--query", "설탕")
        self.assertEqual(shown["first_match"], 1)

    def test_show_without_query_starts_at_the_tail(self):
        e = self.e
        import json as _j
        rows = []
        for i in range(30):
            rows.append({"type": "user", "cwd": "/w/a", "sessionId": U(9), "timestamp": "2026-12-01T10:%02d:00Z" % i,
                         "message": {"role": "user", "content": "질문 %d번" % i}})
            rows.append({"type": "assistant", "cwd": "/w/a", "sessionId": U(9), "timestamp": "2026-12-01T10:%02d:30Z" % i,
                         "message": {"role": "assistant", "content": [{"type": "text", "text": "답 %d번" % i}]}})
        jl(e.root / "claude/-p" / (U(9) + ".jsonl"), rows)
        e.run("index")
        shown = e.run("show", "claude", U(9), "--limit", "10")
        self.assertEqual((shown["offset"], shown["total"], shown["messages"][-1]["text"]), (50, 60, "답 29번"))
        shown = e.run("show", "claude", U(9), "--limit", "10", "--query", "3번")
        self.assertEqual(shown["first_match"], 6)

    def test_pagination(self):
        r = self.e.search("", "--limit", "3")
        self.assertEqual((len(r["sessions"]), r["total"], r["more"]), (3, 4, True))
        r = self.e.search("", "--limit", "3", "--offset", "3")
        self.assertEqual((len(r["sessions"]), r["more"]), (1, False))


class Filters(Base):
    def setUp(self):
        super().setUp()
        e = self.e
        home = str(Path.home())
        e.claude(1, "/w/proj", "cli", "공통 단어 짐", "답")
        e.codex(2, "/w/proj/sub", "cli", "공통 단어 짐", "답")
        e.agy(3, "/w/other", "공통 단어 짐", "답")
        e.claude(4, "/w/proj/deep/er", "cli", "공통 단어 짐", "답")
        e.claude(5, home, "cli", "공통 단어 짐 홈", "답")
        e.claude(6, home + "/child", "cli", "공통 단어 짐 홈아래", "답")
        e.run("index")

    def test_app_filter(self):
        self.assertEqual(self.e.ids(self.e.search("공통 단어", "--app", "codex")), [U(2)])
        self.assertEqual(self.e.ids(self.e.search("공통 단어", "--app", "claude,agy", "--space-folder", "/w/other")), [U(3)])
        self.assertEqual(len(self.e.search("공통 단어", "--app", "claude", "--app", "agy")["sessions"]), 5)

    def test_space_filter_includes_subfolders(self):
        self.assertEqual(self.e.ids(self.e.search("공통", "--space-folder", "/w/proj")), [U(1), U(2), U(4)])
        self.assertEqual(self.e.ids(self.e.search("공통", "--space-folder", "/w/pro")), [])  # 이름 앞부분만 같은 폴더는 아니다

    def test_deeper_space_wins(self):
        r = self.e.search("공통", "--space-folder", "/w/proj", "--exclude-folder", "/w/proj/deep")
        self.assertEqual(self.e.ids(r), [U(1), U(2)])
        r = self.e.search("공통", "--space-folder", "/w/proj/deep")
        self.assertEqual(self.e.ids(r), [U(4)])

    def test_two_folders_of_one_space(self):
        r = self.e.search("공통", "--space-folder", "/w/other", "--space-folder", "/w/proj/deep")
        self.assertEqual(self.e.ids(r), [U(3), U(4)])

    def test_home_folder_matches_exactly(self):
        self.assertEqual(self.e.ids(self.e.search("공통", "--space-folder", str(Path.home()))), [U(5)])

    def test_list_for_sidebar(self):
        r = self.e.run("list", "--folder", "/w/proj", "--limit", "2")
        self.assertEqual((len(r["sessions"]), r["total"], r["more"]), (2, 3, True))


    def test_sidebar_excludes_before_limit_and_search_keeps_all(self):
        for n in range(7, 11):
            self.e.claude(n, "/w/proj", "cli", "공통", "답")
        self.e.run("index")
        args = ["--exclude-session", "codex:" + U(2), "--exclude-session", "claude:" + U(10)]
        result = self.e.run("list", "--folder", "/w/proj", "--limit", "5", *args)
        self.assertEqual(self.e.ids(result), [U(n) for n in (1, 4, 7, 8, 9)])
        self.assertEqual((result["total"], result["more"]), (5, False))
        self.assertEqual(self.e.search("", "--space-folder", "/w/proj")["total"], 7)

    def test_sidebar_all_hidden_or_empty(self):
        for folder, hidden in [("/w/other", True), ("/w/empty", False)]:
            result = self.e.run("list", "--folder", folder, "--exclude-session", "agy:" + U(3))
            self.assertEqual((result["total"], result["sessions"], result["all_hidden"]), (0, [], hidden))
        result = self.e.run("list", "--folder", "/w/other", "--exclude-session", "claude:" + U(3))
        self.assertEqual(result["total"], 1)


class AutoRuns(Base):
    def test_auto_sessions_hidden_by_default(self):
        e = self.e
        e.claude(1, "/w/a", "cli", "사람이 연 대화 가", "답")
        e.claude(2, "/w/a", "sdk-cli", "자동 대화 나", "답")
        e.claude(3, "/w/a", "claude-desktop", "데스크톱 대화 다", "답")
        e.codex(4, "/w/a", "exec", "자동 코덱스 라", "답", originator="codex_exec")
        e.agy(5, "/private/var/folders/xx/T/job", "임시 폴더 마", "답")
        e.agy(6, str(Path.home()) + "/.hidden/work", "점 폴더 바", "답")
        e.agy(7, "/w/a", "하위 대화 사", "답", non_top=1)
        e.agy(8, "/w/a", "보통 대화 아", "답")
        e.run("index")
        self.assertEqual(e.ids(e.search("")), [U(1), U(3), U(8)])
        self.assertEqual(len(e.search("", "--include-auto")["sessions"]), 8)
        self.assertEqual(e.ids(e.search("자동")), [])
        self.assertEqual(e.ids(e.search("자동", "--include-auto")), [U(2), U(4)])
        self.assertEqual(e.run("list", "--folder", "/w/a")["total"], 3)
        self.assertTrue(e.run("status")["apps"]["claude"]["auto"] == 1)


class Missing(Base):
    def test_deleted_source_stays_searchable_but_not_resumable(self):
        e = self.e
        e.claude(1, "/w/a", "cli", "지워질 대화 딸기", "답")
        e.run("index")
        info = e.run("resume-info", "claude", U(1))
        self.assertTrue(info["resumable"])
        self.assertEqual(info["argv"], ["claude", "--resume", U(1)])
        self.assertEqual(info["fork_argv"], ["claude", "--resume", U(1), "--fork-session"])
        (e.root / "claude/-p" / (U(1) + ".jsonl")).unlink()
        e.run("index")
        r = e.search("딸기")
        self.assertEqual(r["total"], 1)
        self.assertTrue(r["sessions"][0]["missing"])
        self.assertEqual(e.run("show", "claude", U(1))["messages"][0]["text"], "지워질 대화 딸기")
        info = e.run("resume-info", "claude", U(1))
        self.assertFalse(info["resumable"])
        self.assertTrue(info["reason"])

    def test_resume_commands(self):
        e = self.e
        e.codex(1, "/w/a", "cli", "질문", "답")
        e.agy(2, "/w/a", "질문", "답")
        e.run("index")
        c = e.run("resume-info", "codex", U(1))
        self.assertEqual((c["argv"], c["fork_argv"]), (["codex", "resume", U(1)], ["codex", "fork", U(1)]))
        a = e.run("resume-info", "agy", U(2))
        self.assertEqual((a["argv"], a["fork_argv"]), (["agy", "--conversation", U(2)], None))
        self.assertFalse(a["folder_exists"])


class DuplicateSources(Base):
    def put(self, project, n, user, answer, mtime):
        path = self.e.root / "claude" / project / (U(n) + ".jsonl")
        jl(path, claude_rows(U(n), "/w/" + project, "cli", user, answer))
        os.utime(str(path), (mtime, mtime))
        return path

    def test_newest_file_is_the_source_and_deleting_other_keeps_session(self):
        e = self.e
        old = self.put("-a", 1, "원래 폴더 질문 하나", "답", 1_700_000_000)
        new = self.put("-b", 1, "다른 폴더에서 이어한 질문", "답", 1_700_001_000)
        e.run("index")
        st = e.run("status")
        self.assertEqual((st["apps"]["claude"]["sessions"], st["apps"]["claude"]["messages"]), (1, 2))
        r = e.search("")["sessions"][0]
        self.assertEqual(r["folder"], "/w/-b")
        self.assertEqual(e.search("다른 폴더")["total"], 1)
        self.assertEqual(e.search("원래 폴더")["total"], 0)
        self.assertEqual(e.run("index")["changed"], 0)  # 두 파일이 서로 덮어쓰며 매번 다시 읽지 않는다
        old.unlink()
        e.run("index")
        self.assertFalse(e.search("")["sessions"][0]["missing"])
        new.unlink()
        e.run("index")
        self.assertTrue(e.search("")["sessions"][0]["missing"])

    def test_source_switches_when_other_file_becomes_newer(self):
        e = self.e
        self.put("-a", 1, "원래 폴더 질문 하나", "답", 1_700_000_000)
        self.put("-b", 1, "다른 폴더에서 이어한 질문", "답", 1_700_001_000)
        e.run("index")
        self.put("-a", 1, "원래 폴더 새 질문입니다", "답", 1_700_002_000)
        e.run("index")
        self.assertEqual(e.search("")["sessions"][0]["folder"], "/w/-a")
        self.assertEqual(e.search("새 질문")["total"], 1)
        self.assertEqual(e.search("다른 폴더")["total"], 0)
        self.assertEqual(e.run("status")["apps"]["claude"]["messages"], 2)

    def test_switching_back_to_unchanged_file_rereads_it(self):
        e = self.e
        a = self.put("-a", 1, "원래 폴더 질문 하나", "답", 1_700_000_000)
        b = self.put("-b", 1, "다른 폴더에서 이어한 질문", "답", 1_700_001_000)
        e.run("index")
        os.utime(str(a), (1_700_005_000, 1_700_005_000))  # 내용은 그대로, 다시 가장 최근
        e.run("index")
        self.assertEqual(e.search("원래 폴더")["total"], 1)
        self.assertEqual(e.search("다른 폴더")["total"], 0)
        self.assertEqual(e.search("")["sessions"][0]["folder"], "/w/-a")

    def test_codex_jsonl_and_zst_together(self):
        e = self.e
        path = e.codex(1, "/w/a", "cli", "같은 세션 고구마", "답")
        copy = path.with_name(path.name + ".keep")
        shutil.copy2(str(path), str(copy))
        subprocess.run([ZSTD, "-q", "--rm", str(path)], check=True)
        shutil.copy2(str(copy), str(path))  # 풀린 .jsonl과 .jsonl.zst가 함께 있다
        copy.unlink()
        e.run("index")
        st = e.run("status")
        self.assertEqual((st["apps"]["codex"]["sessions"], st["apps"]["codex"]["messages"]), (1, 2))
        Path(str(path) + ".zst").unlink()
        e.run("index")
        self.assertFalse(e.search("고구마")["sessions"][0]["missing"])


class Safety(Base):
    def test_sources_untouched_and_private_state(self):
        e = self.e
        e.claude(1, "/w/a", "cli", "질문", "답")
        e.agy(2, "/w/a", "질문", "답")
        e.codex_db(3, "제목")
        before = sorted((str(p.relative_to(e.root)), p.stat().st_mtime_ns, p.stat().st_size) for p in e.root.rglob("*")
                        if p.is_file() and "state" not in p.parts)
        e.run("index")
        e.run("index")
        after = sorted((str(p.relative_to(e.root)), p.stat().st_mtime_ns, p.stat().st_size) for p in e.root.rglob("*")
                       if p.is_file() and "state" not in p.parts)
        self.assertEqual(before, after)
        state = e.root / "state"
        self.assertEqual(oct(state.stat().st_mode & 0o777), "0o700")
        self.assertEqual(oct((state / "index.sqlite").stat().st_mode & 0o777), "0o600")

    def test_search_while_indexing_lock_busy(self):
        import fcntl
        e = self.e
        e.claude(1, "/w/a", "cli", "질문 하나", "답")
        e.run("index")
        (e.root / "state").mkdir(exist_ok=True)
        fd = os.open(str(e.root / "state/index.lock"), os.O_CREAT | os.O_RDWR)
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            self.assertTrue(e.run("index")["busy"])
            self.assertTrue(e.run("status")["indexing"])
            self.assertEqual(e.search("질문")["total"], 1)
        finally:
            os.close(fd)


class TagFilters(Base):
    """태그 검색이 쓰는 --after/--before/--path."""
    def setUp(self):
        super().setUp()
        e = self.e
        self.home = str(Path.home())
        e.claude(1, "/w/proj", "cli", "공통 단어 가", "답")
        e.claude(2, "/w/proj/sub", "cli", "공통 단어 나", "답")
        e.claude(3, "/w/other", "cli", "공통 단어 다", "답")
        e.claude(4, self.home + "/x", "cli", "공통 단어 라", "답")
        e.claude(5, "/w/p%roj_x", "cli", "공통 단어 마", "답")
        e.run("index")
        # claude() 픽스처의 마지막 활동 시각: 2026-12-01T10:00:05Z
        import calendar
        self.t = calendar.timegm((2026, 12, 1, 10, 0, 5))

    def test_after_includes_and_before_excludes_the_boundary(self):
        e = self.e
        self.assertEqual(e.search("공통", "--after", str(self.t))["total"], 5)
        self.assertEqual(e.search("공통", "--after", str(self.t + 1))["total"], 0)
        self.assertEqual(e.search("공통", "--before", str(self.t))["total"], 0)
        self.assertEqual(e.search("공통", "--before", str(self.t + 1))["total"], 5)
        self.assertEqual(e.search("공통", "--after", str(self.t), "--before", str(self.t + 1))["total"], 5)

    def test_span_lower_inclusive_upper_exclusive_open_sides_and_or(self):
        e, t = self.e, self.t
        n = lambda *a: e.search("공통", *a)["total"]  # noqa: E731
        self.assertEqual(n("--span", "%d,%d" % (t, t + 1)), 5)
        self.assertEqual(n("--span", "%d,%d" % (t - 1, t)), 0)
        self.assertEqual(n("--span", "%d," % (t + 1)), 0)
        self.assertEqual(n("--span", ",%d" % (t + 1)), 5)
        self.assertEqual(n("--span", ",%d" % t), 0)
        self.assertEqual(n("--span", "%d,%d" % (t - 9, t - 8), "--span", "%d,%d" % (t, t + 1)), 5)  # OR
        self.assertEqual(n("--span", "%d,%d" % (t - 9, t - 8), "--path", "/w/proj"), 0)  # 다른 조건과는 AND

    def test_dates_alone_without_keywords(self):
        self.assertEqual(self.e.search("", "--after", str(self.t))["total"], 5)

    def test_path_is_folder_and_below(self):
        self.assertEqual(self.e.ids(self.e.search("공통", "--path", "/w/proj")), [U(1), U(2)])

    def test_path_home_includes_everything_below(self):
        self.assertEqual(self.e.ids(self.e.search("공통", "--path", self.home)), [U(4)])

    def test_path_text_matches_anywhere_and_is_or(self):
        e = self.e
        self.assertEqual(e.ids(e.search("공통", "--path", "other")), [U(3)])
        self.assertEqual(e.ids(e.search("공통", "--path", "other", "--path", "/w/proj/sub")), [U(2), U(3)])

    def test_path_special_characters_are_literal(self):
        self.assertEqual(self.e.ids(self.e.search("공통", "--path", "p%roj_x")), [U(5)])
        self.assertEqual(self.e.ids(self.e.search("공통", "--path", "/w/p%roj_x")), [U(5)])
        self.assertEqual(self.e.search("공통", "--path", "p%")["total"], 1)

    def test_tags_and_keywords_are_and(self):
        e = self.e
        self.assertEqual(e.ids(e.search("나", "--path", "/w/proj", "--after", str(self.t))), [U(2)])


class CompactSummary(Base):
    SUMMARY = "This session is being continued from a previous conversation. 요약문고유어"

    def rows(self):
        rows = claude_rows(U(1), "/w/a", "cli", "진짜 사용자 발화", "답")
        rows.insert(2, {"type": "user", "isCompactSummary": True, "cwd": "/w/a", "sessionId": U(1),
                        "timestamp": "2026-12-01T10:00:02.000Z", "message": {"role": "user", "content": self.SUMMARY}})
        return rows

    def test_compact_summary_is_not_indexed(self):
        e = self.e
        jl(e.root / "claude/-p" / (U(1) + ".jsonl"), self.rows())
        e.run("index")
        self.assertEqual(e.search("요약문고유어")["total"], 0)
        texts = [m["text"] for m in e.run("show", "claude", U(1))["messages"]]
        self.assertFalse(any("요약문고유어" in t for t in texts))
        self.assertIn("진짜 사용자 발화", texts[0])

    def test_old_index_is_fixed_and_missing_sessions_are_kept(self):
        e = self.e
        jl(e.root / "claude/-p" / (U(1) + ".jsonl"), self.rows())
        e.claude(2, "/w/a", "cli", "원본 사라질 대화 포도", "답")
        e.run("index")
        (e.root / "claude/-p" / (U(2) + ".jsonl")).unlink()
        e.run("index")
        db = sqlite3.connect(str(e.root / "state/index.sqlite"))
        sid = db.execute("SELECT rid FROM sessions WHERE id=?", (U(1),)).fetchone()[0]
        db.execute("INSERT INTO messages(sid, seq, role, ts, text) VALUES(?,?,?,?,?)", (sid, 99, "user", 1.0, self.SUMMARY))
        db.execute("UPDATE meta SET value='3' WHERE key='schema'")  # 이전 스키마로 되돌린다
        db.commit()
        db.close()
        self.assertEqual(e.search("요약문고유어")["total"], 1)
        e.run("index")
        self.assertEqual(e.search("요약문고유어")["total"], 0)
        self.assertEqual(e.search("진짜")["total"], 1)
        kept = e.search("포도")
        self.assertEqual(kept["total"], 1)
        self.assertTrue(kept["sessions"][0]["missing"])
        db = sqlite3.connect(str(e.root / "state/index.sqlite"))
        self.assertEqual(db.execute("SELECT value FROM meta WHERE key='schema'").fetchone()[0], "4")
        db.close()


class ExcerptWindow(Base):
    def test_match_is_close_to_the_start_of_the_excerpt(self):
        e = self.e
        e.claude(1, "/w/a", "cli", "앞쪽에는 아주 긴 설명이 먼저 나옵니다 그리고 한참 뒤에 포도알 이야기가 나옵니다", "답")
        e.run("index")
        hit = e.search("포도알")["sessions"][0]["excerpt"]
        start = hit["marks"][0][0]
        self.assertEqual(hit["text"][start:hit["marks"][0][1]], "포도알")
        self.assertLessEqual(start, 12)  # …(1자) + 앞 9자 안팎


if __name__ == "__main__":
    unittest.main()
