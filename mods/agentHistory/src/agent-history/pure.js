// herdr 모듈에 기대지 않는 순수 함수(node로 시험한다).
export const norm = (p) => (p || "").replace(/\/+$/, "") || "/";
export const base = (path) => (path || "").replace(/\/+$/, "").split("/").pop() || "~";

export function ago(seconds, now = Date.now() / 1000) {
  if (!seconds) return "";
  const d = Math.max(0, now - seconds);
  if (d < 60) return "방금";
  if (d < 3600) return `${Math.floor(d / 60)}분`;
  if (d < 86400) return `${Math.floor(d / 3600)}시간`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)}일`;
  if (d < 86400 * 365) return `${Math.floor(d / (86400 * 30))}개월`;
  return `${Math.floor(d / (86400 * 365))}년`;
}

export function stamp(seconds) {
  if (!seconds) return "";
  const d = new Date(seconds * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 폴더가 root와 같거나 그 아래인가. 홈 폴더(와 /)는 정확히 같을 때만.
export function within(folder, root, home) {
  const f = norm(folder), r = norm(root);
  if (r === norm(home) || r === "/") return f === r;
  return f === r || f.startsWith(r + "/");
}

// Space가 지금 있는 곳: 첫 터미널의 현재 폴더, 없으면 만든 폴더. `ps`는 panes()를 한 번 읽은 것.
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

export const foldersOf = (s, ps) => [...new Set([s.folder, place(s, ps)].filter(Boolean).map(norm))];

// Space 하나가 가지는 대화 폴더 조건. 더 깊은 폴더를 가진 다른 Space가 있으면 그 폴더는 빼 달라고 한다.
export function scopeFrom(space, all, ps, home) {
  const mine = foldersOf(space, ps);
  const excludes = new Set();
  for (const other of all) {
    if (other.id === space.id || other.machine) continue;
    for (const f of foldersOf(other, ps)) {
      if (mine.some((m) => m !== norm(home) && f !== m && f.startsWith(m + "/"))) excludes.add(f);
    }
  }
  return { folders: mine, excludes: [...excludes] };
}

// 이 폴더의 대화를 가질 Space: 가장 깊게 일치하는 이 컴퓨터의 Space.
export function deepest(folder, all, ps, home) {
  let best = null, depth = -1;
  for (const s of all) {
    if (s.machine) continue;
    for (const f of foldersOf(s, ps)) if (within(folder, f, home) && f.length > depth) { best = s; depth = f.length; }
  }
  return best;
}

export const termsOf = (q) => [...new Set((q ?? "").split(/\s+/).filter(Boolean))];

// 발췌를 [일반, 강조, 일반, …] 조각으로 나눈다.
export function pieces(ex) {
  if (!ex) return [];
  const out = [];
  let at = 0;
  for (const [s, e] of ex.marks ?? []) {
    if (s < at) continue;
    if (s > at) out.push([ex.text.slice(at, s), false]);
    out.push([ex.text.slice(s, e), true]);
    at = e;
  }
  if (at < ex.text.length) out.push([ex.text.slice(at), false]);
  return out;
}

// 앱 필터 순서: ChatGPT / Gemini / Claude
export const APPS = [
  { id: "codex", label: "ChatGPT", icon: "icons/codex.svg", tint: false },
  { id: "agy", label: "Gemini", icon: "icons/antigravity.svg", tint: false },
  { id: "claude", label: "Claude", icon: "icons/claude.svg", tint: false },
];

// 검색창에서 Enter를 눌렀을 때: 검색이 밀려 있거나 도는 중이면, 또는 마지막 검색 뒤에 사용자가 직접 고른 항목이 없으면 검색만 한다.
export function enterAction({ dirty, loading, picked }) {
  return dirty || loading || !picked ? "search" : "resume";
}

// ---- 검색 탭의 목록 폭
export const LIST_DEFAULT = 267;
export const LIST_MIN = 200;
export const CHAT_MIN = 320;
export const WIDE = 620; // 이보다 좁으면 목록과 대화를 번갈아 보여 준다
export const GRIP = 7; // 구분선을 잡는 영역(px)

// 저장된 폭을 창 폭에 맞춘 표시 폭. 채팅이 최소 폭보다 좁아지지 않게 하되 목록은 최소 폭 밑으로 줄지 않는다. 저장값은 건드리지 않는다.
export function clampList(pref, total) {
  const want = Number.isFinite(pref) ? pref : LIST_DEFAULT;
  const max = Math.max(LIST_MIN, total - GRIP - CHAT_MIN);
  return Math.round(Math.min(max, Math.max(LIST_MIN, want)));
}

// 끄는 중의 새 폭: 시작 폭 + 이동 거리. 저장할 값이라 창 폭에는 맞추지 않고 하한만 지킨다.
export const dragWidth = (startWidth, dx, total) => clampList(startWidth + dx, total);

// 앱 드롭다운 버튼 글자
export function appsLabel(selected, apps = APPS) {
  const on = apps.filter((a) => selected.has(a.id));
  if (on.length === apps.length) return "앱: 전체";
  if (on.length === 0) return "앱: 없음";
  return on.map((a) => a.label).join(", ");
}

// props/요청으로 온 앱 목록 → 선택 집합. 없으면 모두 체크.
export const appsFrom = (list, apps = APPS) => new Set(Array.isArray(list) ? list.filter((id) => apps.some((a) => a.id === id)) : apps.map((a) => a.id));

// 밖에서 온 요청(shared "history.request")을 해석한다. cur는 지금의 앱 선택 집합.
// - select(대화 열기)가 오고 apps가 없는데 그 앱이 꺼져 있으면 앱 필터를 모두 체크로 되돌린다.
// - 필터 메뉴에서 온 요청(menu: true, apps·spaceId만)은 입력창 포커스와 보이는 쪽(page)을 건드리지 않는다.
export function interpretRequest(req, cur, apps = APPS) {
  const out = { apps: null, spaceId: undefined, query: null, select: req.select ?? null, page: null, focus: false };
  if (req.apps) out.apps = appsFrom(req.apps, apps);
  else if (req.select && !cur.has(req.select.app)) out.apps = appsFrom(null, apps);
  if ("spaceId" in req) out.spaceId = req.spaceId ?? null;
  if (typeof req.query === "string") out.query = req.query;
  out.page = req.select ? "view" : "list";
  if (req.menu) { out.page = null; out.focus = false; return out; } // 필터 메뉴에서 온 요청: 필터만 바꾼다
  out.focus = true; // 사이드바에서 온 요청(검색 아이콘·더보기·행)은 입력창으로
  return out;
}

// ---- 태그 검색: `space:이름 path:경로 after:날짜 before:날짜 app:이름` + 키워드
export const TAGS = ["space", "path", "after", "before", "date", "app"];
const APP_NAMES = { claude: "claude", chatgpt: "codex", codex: "codex", gemini: "agy", agy: "agy" };
const DATE_HINT = "예: 2026-12-26";

// 날짜 → { ts: 이 컴퓨터 시간대의 그 날 0시(epoch 초), next: 다음 날 0시 }. 읽을 수 없거나 없는 날짜면 null.
// 형식: YYYY-MM-DD · YYYY/MM/DD · YYYYMMDD (월·일은 한 자리도 가능). yearOnly면 YYYY도 받는다(그 해 1월 1일). 시간은 받지 않는다.
// 하루 경계는 86400초를 더하지 않고 달력(Date)으로 계산한다.
export function parseDay(v, yearOnly = false) {
  const s = v ?? "";
  let y, mo, d, m;
  if ((m = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(s))) [y, mo, d] = [m[1], m[3], m[4]];
  else if ((m = /^(\d{4})(\d{2})(\d{2})$/.exec(s))) [y, mo, d] = [m[1], m[2], m[3]];
  else if (yearOnly && (m = /^(\d{4})$/.exec(s))) [y, mo, d] = [m[1], "1", "1"];
  else return null;
  [y, mo, d] = [Number(y), Number(mo), Number(d)];
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return { ts: dt.getTime() / 1000, next: new Date(y, mo - 1, d + 1).getTime() / 1000 };
}
export const parseDate = (v, yearOnly = false) => parseDay(v, yearOnly)?.ts ?? null;

const REASON = {
  date: "날짜 형식이 아닙니다", space: "열려 있는 Space가 없습니다", app: "알 수 없는 앱입니다",
  reversed: "시작일이 종료일보다 늦습니다", gap: "두 날짜 사이에 포함되는 날이 없습니다. 하루는 date:를 쓰세요", apart: "겹치는 날이 없습니다",
};
const quote = (v) => (/\s/.test(v) ? `"${v}"` : v);

// 검색창 글을 태그와 키워드로 나눈다. 해석할 수 없는 태그는 검색에서 빼고 invalid에 이유와 함께 남긴다.
// invalid 항목: { text: 경고에 보일 태그 글자, reason, start, end, fix }. fix는 그 토큰을 입력창에서 지운 뒤 남길 글자("" 이면 통째로 지움).
export function parseQuery(text, home = "") {
  const out = { keywords: [], spaces: [], paths: [], apps: [], days: [], afters: [], befores: [], invalid: [], tagged: false };
  const re = /[^\s":]+:"[^"]*"|"[^"]*"|\S+/g;
  let tok;
  while ((tok = re.exec(text ?? "")) !== null) {
    const raw = tok[0], start = tok.index, end = start + raw.length;
    const m = /^([^\s":]+):(.*)$/s.exec(raw);
    const key = m ? m[1].toLowerCase() : null;
    if (!m || !TAGS.includes(key)) {
      out.keywords.push(raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2 ? raw.slice(1, -1) : raw);
      continue;
    }
    let value = m[2];
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    else value = value.replace(/^"/, "");
    value = value.trim();
    if (!value) continue; // 입력 중
    const bad = (label, reason, fix = "") => out.invalid.push({ text: label, reason, start, end, fix, parts: [{ start, end, fix }] });
    if (key === "space") out.spaces.push({ value, start, end, label: `${m[1]}:${quote(value)}` });
    else if (key === "path") {
      out.tagged = true;
      const h = (home || "").replace(/\/+$/, "");
      out.paths.push(value === "~" ? h || "/" : value.startsWith("~/") ? h + value.slice(1) : value);
    } else if (key === "app") {
      const names = value.split(",").map((x) => x.trim()).filter(Boolean);
      const good = [], wrong = [];
      for (const name of names) {
        const id = APP_NAMES[name.toLowerCase()];
        if (id) { good.push(name); if (!out.apps.includes(id)) out.apps.push(id); } else wrong.push(name);
      }
      if (good.length) out.tagged = true;
      if (wrong.length) bad(`${m[1]}:${wrong.join(",")}`, REASON.app, good.length ? `${m[1]}:${good.join(",")}` : "");
    } else {
      const day = parseDay(value, key !== "date"); // 연도만은 after/before만(date는 하루를 정확히)
      if (day === null) bad(`${m[1]}:${quote(value)}`, REASON.date);
      else {
        out.tagged = true;
        (key === "date" ? out.days : key === "after" ? out.afters : out.befores).push({ ...day, start, end, label: `${m[1]}:${quote(value)}` });
      }
    }
  }
  out.keywords = out.keywords.join(" ");
  return out;
}

// Space 여러 개의 조건을 합친다. 선택된 Space의 폴더가 다른 선택된 Space의 "더 깊은 Space 제외"에 걸려 빠지지 않게 한다.
export function mergeScopes(scopes) {
  const folders = [...new Set(scopes.flatMap((s) => s.folders))];
  const excludes = [...new Set(scopes.flatMap((s) => s.excludes))].filter((e) => !folders.includes(e));
  return { folders, excludes };
}

// 태그의 space 값(문자열 또는 {value})을 폴더 조건으로. all: 지금 열려 있는 이 Mac의 Space들(닫힌 Space는 찾지 않는다).
// 맞는 Space가 없는 값은 missing에 담는다.
export function resolveSpaces(names, all, ps, home) {
  const scopes = [], missing = [];
  for (const entry of names) {
    const name = typeof entry === "string" ? entry : entry.value;
    const needle = name.toLowerCase();
    const hit = all.filter((s) => !s.machine && (s.name ?? "").toLowerCase().includes(needle));
    if (!hit.length) { missing.push(entry); continue; }
    for (const s of hit) scopes.push(scopeFrom(s, all, ps, home));
  }
  return { scope: scopes.length ? mergeScopes(scopes) : null, missing };
}

// 날짜 태그 → 찾을 기간들(epoch 초 [lo, hi), 한쪽이 null이면 열림. 여러 개면 OR)과 유효하지 않은 태그.
// after/before는 그 날 제외(구글 방식): after D → D 다음 날 0시부터, before D → D 0시 전까지. 같은 날이면 date:와 같이 그 날 하루.
// 뒤집힌 기간·사이에 든 날이 없는 기간은 after/before 둘 다, date와 어긋나면 날짜 태그를 모두 뺀다.
export function resolveDates(p) {
  const invalid = [];
  const drop = (items, reason) => invalid.push({
    text: items.map((i) => i.label).join(" "), reason, start: Math.min(...items.map((i) => i.start)),
    parts: items.map((i) => ({ start: i.start, end: i.end, fix: "" })),
  });
  const A = p.afters.reduce((x, y) => (!x || y.ts > x.ts ? y : x), null);
  const B = p.befores.reduce((x, y) => (!x || y.ts < x.ts ? y : x), null);
  let lo = null, hi = null, period = [...p.afters, ...p.befores];
  if (A && B) {
    if (A.ts === B.ts) { lo = A.ts; hi = A.next; }
    else if (A.ts > B.ts) { drop(period, REASON.reversed); period = []; }
    else if (A.next >= B.ts) { drop(period, REASON.gap); period = []; }
    else { lo = A.next; hi = B.ts; }
  } else if (A) lo = A.next;
  else if (B) hi = B.ts;
  const bounded = lo !== null || hi !== null;
  let spans = [];
  if (p.days.length) {
    for (const d of p.days) {
      const l = lo === null ? d.ts : Math.max(lo, d.ts), h = hi === null ? d.next : Math.min(hi, d.next);
      if (l < h) spans.push([l, h]);
    }
    if (!spans.length) { drop([...p.days, ...period], REASON.apart); spans = []; }
  } else if (bounded) spans = [[lo, hi]];
  return { spans, invalid };
}

// 검색창 글 → 보조 프로그램에 넘길 값. 태그 글자는 키워드에 섞이지 않고, 유효하지 않은 태그는 빠진다(invalid).
export function buildQuery(text, ctx) {
  const p = parseQuery(text, ctx.home);
  const sp = resolveSpaces(p.spaces, ctx.spaces, ctx.panes, ctx.home);
  const dates = resolveDates(p);
  const invalid = [...p.invalid, ...dates.invalid];
  for (const m of sp.missing) invalid.push({ text: m.label, reason: REASON.space, start: m.start, parts: [{ start: m.start, end: m.end, fix: "" }] });
  invalid.sort((a, b) => a.start - b.start);
  const spaceTag = sp.scope !== null;
  return {
    keywords: p.keywords, tagged: p.tagged || spaceTag,
    apps: p.apps.length ? p.apps : null,
    scope: sp.scope, paths: p.paths, spans: dates.spans,
    spaceTag, appTag: p.apps.length > 0,
    invalid,
  };
}

// 유효하지 않은 태그를 입력 글에서 지운다(Enter). 키워드와 나머지 태그는 그대로 둔다.
export function stripInvalid(text, invalid) {
  const parts = invalid.flatMap((i) => i.parts).sort((a, b) => a.start - b.start);
  let out = "", at = 0;
  for (const part of parts) {
    out += text.slice(at, part.start) + part.fix;
    at = part.end;
  }
  out += text.slice(at);
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

// 경고 한 줄: `before:2026-13-40 제외됨: 날짜 형식이 아닙니다`
export const warnLine = (item) => `${item.text} 제외됨: ${item.reason}`;

// 셸로 돌아간 터미널에 남은 라벨은 무시한다. 상태와 Space는 구분하지 않는다.
export function activeAgents(agents, terminals) {
  const live = new Map(terminals.filter(t => t.state === "live").map(t => [t.address, t]));
  // 하위 에이전트는 Agents에서 부모 아래에 표시되며 agents()에는 독립 행이 없다.
  const visible = new Map(agents.map(agent => [agent.address, agent]));
  for (const t of live.values()) {
    if (visible.has(t.parent) && !visible.has(t.address) && t.status) {
      visible.set(t.address, { address: t.address, app: t.report?.app ?? t.agent });
    }
  }
  const active = [];
  for (const agent of visible.values()) {
    const t = live.get(agent.address);
    if (!t) continue;
    const app = { "claude-code": "claude", claude: "claude", codex: "codex", agy: "agy", antigravity: "agy" }[agent.app];
    if (!app) continue;
    active.push({
      address: t.address, app, cwd: t.cwd, pid: t.foreground?.pid,
      id: app === "claude" ? t.labels?.["claude.session"] : undefined,
    });
  }
  return active;
}

// lsof -Fn의 파일명만 읽는다. 여러 세션을 연 프로세스는 어느 쪽인지 단정하지 않는다.
export function sessionFromFiles(app, output) {
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  const path = app === "codex"
    ? new RegExp(`^n/.*/sessions/(?:[^/]+/)*rollout-[^/]+-(${uuid})\\.jsonl$`, "i")
    : new RegExp(`^n/.*/(?:brain/(${uuid})(?:/\\.system_generated/logs/transcript\\.jsonl)?|conversations/(${uuid})\\.(?:pb|db(?:-wal|-shm)?))$`, "i");
  const ids = new Set();
  for (const line of output.split("\n")) {
    const match = path.exec(line);
    if (match) ids.add(match[1] ?? match[2]);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

export async function runningSessions(active, files) {
  return Promise.all(active.map(async agent => {
    if (agent.app === "claude" || !agent.pid) return agent;
    return { ...agent, id: sessionFromFiles(agent.app, await files(agent.pid)) };
  }));
}

export const sidebarEmpty = hidden => hidden ? "실행 중인 대화만 있습니다." : "이 Space의 대화가 없습니다.";

export function shouldRecheckFiles({ visible, wasVisible, probing, elapsed, active }) {
  return visible && !probing && (!wasVisible || elapsed >= 5000) &&
    active.some(agent => agent.app !== "claude" && agent.pid);
}
