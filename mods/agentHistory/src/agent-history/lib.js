// History 공용 함수: 보조 프로그램 호출, Space와 대화 폴더 연결, 이어하기.
import { activeAgents, runningSessions } from "./pure.js";
import { View, div, svg, image } from "gpui-kit";
import { APPS, enterAction, ago, stamp, base, norm, within as pureWithin, place, foldersOf, scopeFrom, deepest, termsOf, pieces, LIST_DEFAULT, WIDE, GRIP, clampList, dragWidth, appsLabel, appsFrom, interpretRequest, buildQuery, stripInvalid, warnLine } from "./pure.js";
import { exec, appHome, home, readTextFile, spaces, panes, agents, terminals, run, notify, pickFolder, setShared, shared, focused } from "herdr";

export const appOf = (id) => APPS.find((a) => a.id === id) ?? APPS[0];
export const MOD = "agent-history";

// Herdr가 가진 앱 아이콘. 한 색 글리프(tint)는 글자색을 따른다.
export function appIcon(id, size, color) {
  const a = appOf(id);
  return image(a.icon).w(size).h(size).flex_none(); // 아이콘 svg에 색이 들어 있어 이미지로 그린다(Spaces·Agents와 같다)
}

const helper = () => `${appHome()}/mods/${MOD}/bin/agent-history`;

// 보조 프로그램을 부르고 JSON을 돌려준다. 실패는 {ok:false, error}.
export async function call(args, timeout = 60000) {
  try {
    const r = await exec(helper(), args, { timeout });
    try { return JSON.parse(r.stdout); } catch { return { ok: false, error: (r.stderr || r.stdout || "보조 프로그램을 실행하지 못했습니다.").trim().slice(0, 200) }; }
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e).slice(0, 200) };
  }
}

export { APPS, enterAction, ago, stamp, base, norm, foldersOf, place, termsOf, pieces, LIST_DEFAULT, WIDE, GRIP, clampList, dragWidth, appsLabel, appsFrom, interpretRequest, buildQuery, stripInvalid, warnLine };
export const within = (folder, root) => pureWithin(folder, root, home());
export const scopeOf = (space, ps) => scopeFrom(space, spaces(), ps, home());
export const spaceFor = (folder, ps) => deepest(folder, spaces(), ps, home());

export function scopeArgs(scope, flag) {
  return [...scope.folders.flatMap((f) => [flag, f]), ...scope.excludes.flatMap((f) => ["--exclude-folder", f])];
}

export const activeSpace = () => spaces().find((s) => s.active) ?? null;

// ---- 설정(config.json): 앱별 추가 인자
const DEFAULT_CONFIG = { extraArgs: { claude: [], codex: [], agy: [] } };
export async function readConfig() {
  try {
    const text = await readTextFile(`${appHome()}/mods/${MOD}/config.json`);
    if (!text) return DEFAULT_CONFIG;
    const raw = JSON.parse(text)?.extraArgs ?? {};
    const out = { extraArgs: {} };
    for (const a of APPS) out.extraArgs[a.id] = Array.isArray(raw[a.id]) ? raw[a.id].filter((x) => typeof x === "string") : [];
    return out;
  } catch {
    return DEFAULT_CONFIG;
  }
}

// ---- 이어하기
export const currentAgents = () => activeAgents(agents(), terminals());

async function openFiles(pid) {
  try {
    const r = await exec("lsof", ["-p", String(pid), "-Fn"], { timeout: 8000 });
    return r.stdout;
  } catch {
    return "";
  }
}

export const running = (active) => runningSessions(active, openFiles);

export async function findRunning(app, id, folder) {
  const mine = currentAgents().filter(agent => agent.app === app);
  const match = (await running(mine)).find(agent => agent.id === id);
  if (match) return { terminal: match.address };
  return mine.some(t => t.cwd && norm(t.cwd) === norm(folder)) ? { unsure: true } : null;
}

// 대화를 이어 간다. fork: 복사본으로(지원하는 앱만). 이미 열려 있으면 그 pane으로 간다.
let resuming = false;
export async function resume(session, opts = {}) {
  if (resuming) return; // 버튼과 Enter를 연달아 눌러도 탭이 둘 생기지 않게
  resuming = true;
  try { await resumeNow(session, opts); } finally { resuming = false; }
}

async function resumeNow(session, { fork = false } = {}) {
  const info = await call(["resume-info", session.app, session.id]);
  if (!info.ok) return notify({ title: "이어할 수 없습니다", body: info.error, level: "error" });
  if (!info.resumable) return notify({ title: "이어할 수 없습니다", body: info.reason, level: "warning" });
  if (fork && !info.fork_argv) return notify({ title: "복사본으로 이어할 수 없습니다", body: `${appOf(session.app).label}은 지원하지 않습니다.`, level: "warning" });
  if (!fork) {
    const open = await findRunning(session.app, session.id, info.folder);
    if (open?.terminal) return run("pane.focus", { terminal: open.terminal });
    if (open?.unsure) notify({ title: "열려 있는 세션인지 확인하지 못했습니다", body: "같은 폴더에서 실행 중인 에이전트가 있어, 이 대화를 새 탭에서 이어합니다.", level: "warning" });
  }
  let folder = info.folder;
  if (!info.folder_exists) {
    notify({ title: "대화 폴더가 없습니다", body: `${info.folder || "(알 수 없음)"} 대신 폴더를 고르세요.`, level: "info" });
    folder = await pickFolder({ prompt: "여기서 이어하기" });
    if (!folder) return;
  }
  const config = await readConfig();
  const argv = fork ? info.fork_argv : info.argv;
  const full = [argv[0], ...config.extraArgs[session.app], ...argv.slice(1)];
  const ps = panes();
  const target = spaceFor(folder, ps) ?? activeSpace();
  run("tab.new", { name: (fork ? "복사: " : "") + (session.title || appOf(session.app).label).slice(0, 40), space: target?.id, folder, argv: full });
}

// 검색 화면 탭을 연다(이미 있으면 그 탭으로 간다). request: { spaceId?, select?: {app,id}, query?, apps? }
export function openSearch(request = {}) {
  setShared("history.request", { ...request, n: Date.now() });
  const pane = panes().find((p) => p.mod === MOD && !p.terminal);
  if (pane) run("tab.select", { id: pane.tab });
  else run("tab.new", { mod: MOD, props: { role: "search" }, name: "History" });
}

export { shared };
