// pure.js 시험: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { APPS, enterAction, ago, within, scopeFrom, deepest, pieces, termsOf, foldersOf } from "../src/agent-history/pure.js";

const HOME = "/Users/u";
const sp = (id, folder, extra = {}) => ({ id, folder, tabs: [{ id: `${id}-t` }], machine: null, ...extra });

test("ago", () => {
  const now = 1_000_000;
  assert.equal(ago(now - 10, now), "방금");
  assert.equal(ago(now - 3 * 3600, now), "3시간");
  assert.equal(ago(now - 2 * 86400, now), "2일");
  assert.equal(ago(now - 90, now), "1분");
  assert.equal(ago(null, now), "");
});

test("within: 홈은 정확히 같을 때만", () => {
  assert.ok(within("/Users/u/developer/a", "/Users/u/developer", HOME));
  assert.ok(within("/Users/u/developer", "/Users/u/developer/", HOME));
  assert.ok(!within("/Users/u/developerX", "/Users/u/developer", HOME));
  assert.ok(within(HOME, HOME, HOME));
  assert.ok(!within("/Users/u/anything", HOME, HOME));
});

test("Space 폴더는 folder와 첫 터미널의 현재 폴더 둘 다", () => {
  const s = sp("s1", "/Users/u/developer");
  const ps = [{ tab: "s1-t", cwd: "/Users/u/developer/projects/herdr" }];
  assert.deepEqual(foldersOf(s, ps), ["/Users/u/developer", "/Users/u/developer/projects/herdr"]);
});

test("더 깊은 Space가 있으면 상위 Space에서 뺀다", () => {
  const a = sp("a", "/Users/u/developer"), b = sp("b", "/Users/u/developer/projects/caretrace"), c = sp("c", "/Users/u/other");
  const all = [a, b, c];
  assert.deepEqual(scopeFrom(a, all, [], HOME).excludes, ["/Users/u/developer/projects/caretrace"]);
  assert.deepEqual(scopeFrom(b, all, [], HOME).excludes, []);
  assert.deepEqual(scopeFrom(c, all, [], HOME).excludes, []);
});

test("홈 Space는 제외할 것이 없다(정확히 같은 폴더만 보므로)", () => {
  const home = sp("h", HOME), a = sp("a", "/Users/u/developer");
  assert.deepEqual(scopeFrom(home, [home, a], [], HOME).excludes, []);
});

test("원격 Space는 제외 대상이 아니다", () => {
  const a = sp("a", "/srv"), r = sp("r", "/srv/app", { machine: "vps" });
  assert.deepEqual(scopeFrom(a, [a, r], [], HOME).excludes, []);
});

test("이어하기 대상 Space는 가장 깊게 일치하는 쪽", () => {
  const a = sp("a", "/Users/u/developer"), b = sp("b", "/Users/u/developer/projects/caretrace");
  assert.equal(deepest("/Users/u/developer/projects/caretrace/app", [a, b], [], HOME).id, "b");
  assert.equal(deepest("/Users/u/developer/x", [a, b], [], HOME).id, "a");
  assert.equal(deepest("/elsewhere", [a, b], [], HOME), null);
});

test("발췌 조각과 검색어", () => {
  assert.deepEqual(pieces({ text: "ab메뉴cd", marks: [[2, 4]] }), [["ab", false], ["메뉴", true], ["cd", false]]);
  assert.deepEqual(pieces(null), []);
  assert.deepEqual(termsOf("  사과  파이 사과"), ["사과", "파이"]);
});

test("Enter: 검색이 밀렸거나 직접 고른 항목이 없으면 검색만", () => {
  assert.equal(enterAction({ dirty: true, loading: false, picked: true }), "search");
  assert.equal(enterAction({ dirty: false, loading: true, picked: true }), "search");
  assert.equal(enterAction({ dirty: false, loading: false, picked: false }), "search");
  assert.equal(enterAction({ dirty: false, loading: false, picked: true }), "resume");
});

test("앱 필터 순서는 ChatGPT / Gemini / Claude", () => {
  assert.deepEqual(APPS.map((a) => a.label), ["ChatGPT", "Gemini", "Claude"]);
});

import { clampList, dragWidth, appsLabel, appsFrom, LIST_DEFAULT, LIST_MIN, CHAT_MIN, GRIP } from "../src/agent-history/pure.js";

test("clampList: 기본 267, 최소 200, 채팅 최소 320", () => {
  assert.equal(LIST_DEFAULT, 267);
  assert.equal(clampList(NaN, 1000), 267);
  assert.equal(clampList(100, 1000), LIST_MIN);
  assert.equal(clampList(500, 1200), 500);
  assert.equal(clampList(500, 800), 800 - GRIP - CHAT_MIN); // 창이 좁으면 표시 폭만 줄인다
  assert.equal(clampList(500, 500), LIST_MIN); // 너무 좁으면 목록 최소 폭
});

test("dragWidth: 시작 폭 + 이동 거리, 범위 안으로", () => {
  assert.equal(dragWidth(267, 50, 1000), 317);
  assert.equal(dragWidth(267, -300, 1000), LIST_MIN);
  assert.equal(dragWidth(267, 900, 1000), 1000 - GRIP - CHAT_MIN);
});

test("appsLabel / appsFrom", () => {
  assert.equal(appsLabel(appsFrom(null)), "앱: 전체");
  assert.equal(appsLabel(new Set(["claude"])), "Claude");
  assert.equal(appsLabel(new Set(["claude", "codex"])), "ChatGPT, Claude"); // 앱 순서대로
  assert.equal(appsLabel(new Set()), "앱: 없음");
  assert.equal(appsFrom(["claude", "x"]).size, 1);
  assert.equal(appsFrom([]).size, 0);
});

import { interpretRequest } from "../src/agent-history/pure.js";

test("interpretRequest: 필터 메뉴의 요청은 포커스·page를 건드리지 않는다", () => {
  const r = interpretRequest({ menu: true, apps: ["claude"], n: 1 }, new Set(["claude", "codex", "agy"]));
  assert.deepEqual([...r.apps], ["claude"]);
  assert.equal(r.focus, false);
  assert.equal(r.page, null);
  const s = interpretRequest({ menu: true, spaceId: "sp1", n: 2 }, new Set(["claude"]));
  assert.equal(s.spaceId, "sp1");
  assert.equal(s.apps, null);
  assert.equal(s.focus, false);
});

test("interpretRequest: 대화 열기는 꺼진 앱이면 모두 체크로 되돌리고 대화 쪽을 연다", () => {
  const off = interpretRequest({ select: { app: "codex", id: "x" }, n: 1 }, new Set(["claude"]));
  assert.equal(off.apps.size, 3);
  assert.equal(off.page, "view");
  assert.equal(off.focus, true);
  assert.equal(interpretRequest({ select: { app: "codex", id: "x" } }, new Set()).apps.size, 3); // 모두 꺼진 상태
  assert.equal(interpretRequest({ select: { app: "claude", id: "x" } }, new Set(["claude"])).apps, null); // 켜져 있으면 그대로
  const given = interpretRequest({ select: { app: "codex", id: "x" }, apps: ["claude"] }, new Set(["claude"]));
  assert.deepEqual([...given.apps], ["claude"]); // apps가 함께 오면 그 값을 따른다
});

test("interpretRequest: 검색어 요청은 목록으로 포커스", () => {
  const q = interpretRequest({ query: "메뉴" }, new Set(["claude"]));
  assert.equal(q.query, "메뉴");
  assert.equal(q.page, "list");
  assert.equal(q.focus, true);
});

test("interpretRequest: 사이드바의 Space 요청은 목록으로 포커스", () => {
  const r = interpretRequest({ spaceId: "sp1" }, new Set(["claude"]));
  assert.equal(r.focus, true);
  assert.equal(r.page, "list");
});

import { parseDate, parseDay, resolveDates, parseQuery, mergeScopes, resolveSpaces, buildQuery, stripInvalid, warnLine } from "../src/agent-history/pure.js";

const local = (y, m, d) => new Date(y, m - 1, d).getTime() / 1000;

test("parseDate: 세 형식·연도만·한 자리 월일, 없는 날짜·시간은 오류", () => {
  assert.equal(parseDate("2026-12-26"), local(2026, 12, 26));
  assert.equal(parseDate("20260101"), local(2026, 1, 1));
  assert.equal(parseDate("2026/12/26"), local(2026, 12, 26));
  assert.equal(parseDate("2026-1-5"), local(2026, 1, 5));
  assert.equal(parseDate("2026", true), local(2026, 1, 1));
  assert.equal(parseDate("2026"), null); // date:는 연도만 안 된다
  for (const bad of ["2026-02-30", "2026-13-01", "abc", "2026-12-26x", "202612", "2026-12", "2026-12-26T10:00", "2026-12-26 10:00", ""]) assert.equal(parseDate(bad, true), null, bad);
  const d = parseDay("2026-03-29"); // 달력으로 다음 날을 구한다(서머타임이 있는 시간대에서도 안전)
  assert.equal(d.next, local(2026, 3, 30));
});

test("parseQuery: 사용자의 예시 문장", () => {
  const p = parseQuery("space:CareTrace path:~/playground before:2026-12-26 after:20260101", HOME);
  assert.deepEqual(p.spaces.map((x) => x.value), ["CareTrace"]);
  assert.deepEqual(p.paths, ["/Users/u/playground"]);
  assert.equal(p.befores[0].ts, local(2026, 12, 26));
  assert.equal(p.afters[0].ts, local(2026, 1, 1));
  assert.equal(p.keywords, "");
  assert.deepEqual(p.invalid, []);
  assert.ok(p.tagged);
});

test("parseQuery: 섞어 쓰기·순서·대소문자·따옴표", () => {
  const p = parseQuery('메뉴 SPACE:"My Space" After:2026-12-01 설치', HOME);
  assert.equal(p.keywords, "메뉴 설치");
  assert.deepEqual(p.spaces.map((x) => x.value), ["My Space"]);
  assert.equal(p.afters[0].ts, local(2026, 12, 1));
  const q = parseQuery('"space:abc" foo:bar http://x.y/z', HOME);
  assert.equal(q.keywords, "space:abc foo:bar http://x.y/z");
  assert.equal(q.tagged, false);
});

test("parseQuery: 값이 비면 무시, path:~, 포함 검색, 특수문자", () => {
  const p = parseQuery("space: path: 메뉴", HOME);
  assert.deepEqual(p.spaces, []);
  assert.equal(p.keywords, "메뉴");
  assert.equal(p.tagged, false);
  assert.deepEqual(parseQuery("path:~", HOME).paths, ["/Users/u"]);
  assert.deepEqual(parseQuery("path:caretrace", HOME).paths, ["caretrace"]);
  assert.equal(parseQuery("100% _a_ (b)", HOME).keywords, "100% _a_ (b)");
});

test("parseQuery: 같은 태그 여러 번 — OR / 가장 늦은 after / 가장 이른 before", () => {
  const p = parseQuery("app:claude,chatgpt app:gemini after:2026-01-01 after:2026-03-01 before:2026-12-01 before:2026-06-01 space:a space:b", HOME);
  assert.deepEqual(p.apps, ["claude", "codex", "agy"]);
  assert.deepEqual(p.spaces.map((x) => x.value), ["a", "b"]);
  const r = resolveDates(p);
  assert.deepEqual(r.spans, [[local(2026, 3, 2), local(2026, 6, 1)]]); // after 3/1 제외 → 3/2부터, before 6/1 제외
});

test("parseQuery: 잘못된 값은 검색에서 빠지고 이유가 남는다", () => {
  const p = parseQuery("before:2026-13-40 after:abc app:foo 메뉴", HOME);
  assert.equal(p.invalid.length, 3);
  assert.equal(warnLine(p.invalid[0]), "before:2026-13-40 제외됨: 날짜 형식이 아닙니다");
  assert.deepEqual([p.befores.length, p.afters.length], [0, 0]);
  assert.deepEqual(p.apps, []);
  assert.equal(p.keywords, "메뉴"); // 태그 글자는 키워드로 찾지 않는다
  assert.equal(p.tagged, false);
});

test("parseQuery: app 일부만 틀리면 틀린 값만 뺀다, 유효한 같은 종류 태그는 그대로", () => {
  const p = parseQuery("app:claude,abc after:2026-01-01 after:xyz", HOME);
  assert.deepEqual(p.apps, ["claude"]);
  assert.equal(p.afters[0].ts, local(2026, 1, 1));
  assert.deepEqual(p.invalid.map(warnLine), ["app:abc 제외됨: 알 수 없는 앱입니다", "after:xyz 제외됨: 날짜 형식이 아닙니다"]);
  assert.equal(p.invalid[0].fix, "app:claude");
});

const ps = [];
const sps = [
  sp("a", "/Users/u/developer"),
  sp("b", "/Users/u/developer/projects/caretrace", { name: "CareTrace_v3" }),
  sp("c", "/Users/u/developer/projects/caretrace/sub", { name: "sub" }),
];
sps[0].name = "dev"; sps[2].name = "sub";

test("resolveSpaces: 열려 있는 Space만 여러 개 맞으면 모두, 닫힌 이름은 맞는 Space가 없다", () => {
  const r = resolveSpaces(["caretrace"], sps, ps, HOME);
  assert.deepEqual(r.missing, []);
  assert.ok(r.scope.folders.includes("/Users/u/developer/projects/caretrace"));
  assert.deepEqual(r.scope.excludes, ["/Users/u/developer/projects/caretrace/sub"]); // 선택 안 된 더 깊은 Space는 뺀다
  const closed = resolveSpaces(["CareTrace-legacy"], sps, ps, HOME); // 닫힌 Space 이름(열려 있지 않음)
  assert.equal(closed.scope, null);
  assert.deepEqual(closed.missing, ["CareTrace-legacy"]);
  const none = resolveSpaces(["abc"], sps, ps, HOME);
  assert.equal(none.scope, null);
  assert.deepEqual(none.missing, ["abc"]);
});

test("buildQuery: 닫힌 Space 이름은 그 태그만 빠지고 경고(열려 있는 Space가 없습니다)", () => {
  const b = buildQuery("메뉴 space:CareTrace-legacy", { home: HOME, spaces: sps, panes: ps });
  assert.equal(b.spaceTag, false);
  assert.equal(b.keywords, "메뉴");
  assert.deepEqual(b.invalid.map(warnLine), ["space:CareTrace-legacy 제외됨: 열려 있는 Space가 없습니다"]);
});

test("mergeScopes: 선택된 Space의 폴더는 다른 선택된 Space의 제외에서 빠진다", () => {
  const r = resolveSpaces(["dev", "caretrace"], sps, ps, HOME, []);
  assert.ok(r.scope.folders.includes("/Users/u/developer"));
  assert.ok(r.scope.folders.includes("/Users/u/developer/projects/caretrace"));
  assert.ok(!r.scope.excludes.includes("/Users/u/developer/projects/caretrace"));
  assert.ok(r.scope.excludes.includes("/Users/u/developer/projects/caretrace/sub"));
  assert.deepEqual(mergeScopes([{ folders: ["/a"], excludes: ["/a/b"] }, { folders: ["/a/b"], excludes: [] }]), { folders: ["/a", "/a/b"], excludes: [] });
});

test("buildQuery: 태그만 있으면 키워드는 비고, 앱 태그가 우선", () => {
  const b = buildQuery("app:claude after:2026-01-01", { home: HOME, spaces: sps, panes: ps });
  assert.equal(b.keywords, "");
  assert.deepEqual(b.apps, ["claude"]);
  assert.ok(b.appTag && !b.spaceTag);
  assert.deepEqual(b.invalid, []);
});

test("buildQuery: 맞는 Space가 없으면 그 태그만 빠지고 드롭다운으로 돌아간다", () => {
  const ctx = { home: HOME, spaces: sps, panes: ps };
  const e = buildQuery("space:nope 메뉴", ctx);
  assert.equal(e.keywords, "메뉴");
  assert.equal(e.spaceTag, false);
  assert.equal(e.scope, null);
  assert.deepEqual(e.invalid.map(warnLine), ["space:nope 제외됨: 열려 있는 Space가 없습니다"]);
  const some = buildQuery("space:nope space:caretrace", ctx); // 유효한 space가 하나라도 있으면 그것을 쓴다
  assert.equal(some.spaceTag, true);
  assert.equal(some.invalid.length, 1);
  assert.equal(buildQuery('space:"My Space"', ctx).invalid[0].text, 'space:"My Space"');
});

test("stripInvalid: Enter로 유효하지 않은 태그만 입력창에서 지운다", () => {
  const ctx = { home: HOME, spaces: sps, panes: ps };
  const text = "메뉴 before:2026-13-40  space:nope app:claude,abc 설치 after:2026-01-01";
  const b = buildQuery(text, ctx);
  assert.equal(b.invalid.length, 3);
  assert.equal(stripInvalid(text, b.invalid), "메뉴 app:claude 설치 after:2026-01-01");
  assert.equal(stripInvalid("before:xx", buildQuery("before:xx", ctx).invalid), "");
  assert.equal(stripInvalid("메뉴", []), "메뉴");
});

test("입력 중인 태그는 비어 있으면 무시된다(경고 없음)", () => {
  const b = buildQuery("메뉴 before: space:", { home: HOME, spaces: sps, panes: ps });
  assert.deepEqual(b.invalid, []);
  assert.equal(b.keywords, "메뉴");
});

const C = { home: HOME, spaces: sps, panes: ps };
const spansOf = (q) => buildQuery(q, C).spans;

test("날짜 기간: after·before 모두 그 날 제외, 앞뒤 1초 경계", () => {
  assert.deepEqual(spansOf("after:2026-12-01"), [[local(2026, 12, 2), null]]);
  assert.deepEqual(spansOf("before:2026-12-26"), [[null, local(2026, 12, 26)]]);
  assert.deepEqual(spansOf("after:2026-12-01 before:2026-12-26"), [[local(2026, 12, 2), local(2026, 12, 26)]]);
  // 하한은 포함(>=)이라 12/2 0시 정각은 들어가고, 1초 전(12/1 밤)은 빠진다. 경계 쿼리는 Python 시험(test_span_...)이 본다.
  assert.deepEqual(spansOf("after:2026"), [[local(2026, 1, 2), null]]);
});

test("날짜 기간: date와 같은 날 after·before는 하루", () => {
  const one = [[local(2026, 12, 24), local(2026, 12, 25)]];
  assert.deepEqual(spansOf("date:2026-12-24"), one);
  assert.deepEqual(spansOf("after:2026-12-24 before:2026-12-24"), one);
  assert.deepEqual(spansOf("date:20261224"), one);
  assert.equal(buildQuery("after:2026-12-24 before:2026-12-24", C).invalid.length, 0);
});

test("날짜 기간: 사이에 든 날이 없거나 뒤집히면 둘 다 제외하고 경고", () => {
  const gap = buildQuery("메뉴 after:2026-12-26 before:2026-12-27", C);
  assert.deepEqual(gap.spans, []);
  assert.equal(warnLine(gap.invalid[0]), "after:2026-12-26 before:2026-12-27 제외됨: 두 날짜 사이에 포함되는 날이 없습니다. 하루는 date:를 쓰세요");
  assert.equal(stripInvalid("메뉴 after:2026-12-26 before:2026-12-27", gap.invalid), "메뉴");
  const rev = buildQuery("after:2026-12-26 before:2026-12-01", C);
  assert.deepEqual(rev.spans, []);
  assert.equal(warnLine(rev.invalid[0]), "after:2026-12-26 before:2026-12-01 제외됨: 시작일이 종료일보다 늦습니다");
  assert.equal(buildQuery("after:2026-12-26 before:2026-12-28", C).invalid.length, 0); // 사이에 27일이 든다
});

test("날짜 기간: date 여러 개는 OR, 기간과 어긋나면 날짜 태그를 모두 뺀다", () => {
  assert.equal(spansOf("date:2026-12-01 date:2026-12-03").length, 2);
  assert.deepEqual(spansOf("date:2026-12-01 date:2026-12-03 after:2026-12-01"), [[local(2026, 12, 3), local(2026, 12, 4)]]);
  const apart = buildQuery("date:2026-12-01 after:2026-12-10 메뉴", C);
  assert.deepEqual(apart.spans, []);
  assert.equal(warnLine(apart.invalid[0]), "date:2026-12-01 after:2026-12-10 제외됨: 겹치는 날이 없습니다");
  assert.equal(stripInvalid("date:2026-12-01 after:2026-12-10 메뉴", apart.invalid), "메뉴");
});

test("date:2026(연도만)과 시간이 붙은 날짜는 오류로 빠진다", () => {
  const b = buildQuery("date:2026 after:2026-12-26T10:00 메뉴", C);
  assert.equal(b.invalid.length, 2);
  assert.deepEqual(b.spans, []);
  assert.equal(b.keywords, "메뉴");
});

import { activeAgents, runningSessions, sessionFromFiles, sidebarEmpty, shouldRecheckFiles } from "../src/agent-history/pure.js";

test("agents에 없는 셸의 남은 라벨은 무시하고 모든 상태의 세션을 찾는다", () => {
  const agents = ["working", "idle", "done", "blocked"].map((status, i) =>
    ({ address: String(i), app: "claude-code", status, space: String(i) }));
  const terminals = ["0", "1", "2", "3", "shell"].map(address =>
    ({ address, state: "live", labels: { "claude.session": address } }));
  assert.deepEqual(activeAgents(agents, terminals).map(a => a.id), ["0", "1", "2", "3"]);
  terminals[0].labels["claude.session"] = "new";
  assert.equal(activeAgents(agents, terminals)[0].id, "new");
});

test("터미널마다 한 번만 lsof를 읽고 확실한 파일만 사용한다", async () => {
  const id = "12345678-1111-2222-3333-123456789abc";
  const codex = `n/u/.codex/sessions/2026/01/02/rollout-2026-01-02T00-00-00-${id}.jsonl`;
  const agy = `n/u/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`;
  const calls = [];
  const agents = [{ app: "claude", id: "a" }, { app: "codex", pid: 1 }, { app: "agy", pid: 2 }];
  const sessions = await runningSessions(agents, pid => {
    calls.push(pid);
    return pid === 1 ? codex : agy;
  });
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(sessions.map(a => a.id), ["a", id, id]);
  assert.equal(sessionFromFiles("codex", `n/tmp/${id}.jsonl`), null);
  assert.equal(sessionFromFiles("codex", codex + "\n" + codex.replace("12345678", "87654321")), null);
  assert.equal(sessionFromFiles("agy", `n/u/conversations/${id}.pb`), id);
});

test("사이드바 빈 상태 구분", () => {
  assert.equal(sidebarEmpty(true), "실행 중인 대화만 있습니다.");
  assert.equal(sidebarEmpty(false), "이 Space의 대화가 없습니다.");
});

test("Agents의 부모 아래 실행 중인 하위 에이전트만 포함한다", () => {
  const agents = [{ address: "parent", app: "claude-code" }];
  const child = { state: "live", parent: "parent", status: "working", agent: "codex", foreground: { pid: 123 } };
  const terminals = [
    { address: "parent", state: "live" },
    { ...child, address: "running" },
    { ...child, address: "ended", status: null },
    { ...child, address: "other", parent: "absent" },
  ];
  assert.deepEqual(activeAgents(agents, terminals).map(a => a.address), ["parent", "running"]);
});

test("agy lsof -Fn에서 DB와 WAL·SHM을 같은 세션으로 읽는다", () => {
  const id = "12345678-1111-2222-3333-123456789abc";
  const root = "/Users/u/.gemini/antigravity-cli";
  const output = [
    "p123", "fcwd", "n/private/tmp/test", "f10", `n${root}/conversation_summaries.db`,
    "f11", `n${root}/conversations/${id}.db-shm`,
    "f12", `n${root}/conversations/${id}.db`,
    "f13", `n${root}/conversations/${id}.db-wal`,
    "f14", `n${root}/brain/${id}/.system_generated`, "",
  ].join("\n");
  assert.equal(sessionFromFiles("agy", output), id);
  // 응답 뒤 DB가 닫혀도 전경 프로세스가 세션 폴더를 계속 연다.
  const idle = ["p123", "f20", `n${root}/brain/${id}`, "f21", `n${root}/brain/${id}/scratch`].join("\n");
  assert.equal(sessionFromFiles("agy", idle), id);
  assert.equal(sessionFromFiles("agy", idle + `\nn${root}/brain/${id.replace("12345678", "87654321")}`), null);
  for (const suffix of ["db", "db-wal", "db-shm"]) {
    assert.equal(sessionFromFiles("agy", `n${root}/conversations/${id}.${suffix}`), id);
  }
  assert.equal(sessionFromFiles("agy", output + `n${root}/conversations/${id.replace("12345678", "87654321")}.db`), null);
  assert.equal(sessionFromFiles("agy", `n${root}/conversations/${id}.db.bak`), null);
  assert.equal(sessionFromFiles("agy", `n${root}/conversation_summaries.db`), null);
});

test("파일 재확인은 창이 보일 때만, 다시 보이면 5초 전에라도 실행한다", () => {
  const state = { visible: true, wasVisible: true, probing: false, elapsed: 5000, active: [{ app: "agy", pid: 123 }] };
  assert.equal(shouldRecheckFiles(state), true);
  assert.equal(shouldRecheckFiles({ ...state, visible: false }), false);
  assert.equal(shouldRecheckFiles({ ...state, elapsed: 4999 }), false);
  assert.equal(shouldRecheckFiles({ ...state, wasVisible: false, elapsed: 1000 }), true);
  assert.equal(shouldRecheckFiles({ ...state, probing: true }), false);
  assert.equal(shouldRecheckFiles({ ...state, active: [{ app: "claude", pid: 123 }] }), false);
});
