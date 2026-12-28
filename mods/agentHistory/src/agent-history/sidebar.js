// 사이드바 History: 지금 선택된 Space의 대화를 최근 순으로 5개와 더보기, 머리글 오른쪽에 검색 아이콘.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, panes, theme, window, layout, checking, run, nextCommand } from "herdr";
import { currentAgents, running, ago, appIcon, call, scopeArgs, scopeOf, activeSpace, findRunning, resume, openSearch, MOD } from "./lib.js";

import { sidebarEmpty, shouldRecheckFiles } from "./pure.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}
// spaces-history와 같은 기준: 사이드바 너비가 이보다 좁으면 아이콘만 남긴다.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

const LIMIT = 5;
const POLL = 60000;

export default class Sidebar {
  init(_props, cx) {
    this.items = [];
    this.total = 0;
    this.state = "loading"; // loading | ok | error
    this.error = "";
    this.indexing = false;
    this.allHidden = false;
    this.probing = false;
    this.hot = null;
    this.seq = 0;
    this.key = "";
    this.last = new Map(); // 에이전트 주소 -> 마지막 상태
    if (checking()) return;
    this.visible = window()?.visible;
    this.key = this.scopeKey();
    this.active = currentAgents();
    this.agentKey = JSON.stringify(this.active);
    this.refresh(cx, true);
    // 라벨·PID 변경은 즉시 반영하고, 같은 PID에서 바뀐 파일은 5초마다 확인한다.
    cx.timer.every(1000, (cx) => this.watch(cx));
    // agent-history.search {query?, apps?, spaceId?, select?}: 명령 팔레트와 `herdr-app do`로 검색 탭을 연다.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        localStorage.setItem("lastCommand", JSON.stringify(c));
        const m = typeof c === "string" ? c.match(/^(?:agent-history\.)?search\b\s*(.*)$/s) : null;
        if (!m) continue;
        let args = {};
        try { args = m[1] ? JSON.parse(m[1]) : {}; } catch { args = {}; }
        const ok = (k) => (k in args ? { [k]: args[k] } : {});
        openSearch({ ...ok("query"), ...ok("apps"), ...ok("select"), spaceId: "spaceId" in args ? args.spaceId : null });
      }
    });
    // 밖에서 만든 대화(터미널 밖 실행)를 위해 창이 보일 때 60초마다.
    cx.timer.every(POLL, (cx) => { if (window()?.visible) this.refresh(cx, true); });
  }

  scope() {
    const space = activeSpace();
    if (!space) return null;
    return { space, machine: space.machine, ...scopeOf(space, panes()) };
  }

  scopeKey() {
    const sc = this.scope();
    return sc ? `${sc.space.id}|${sc.folders.join(",")}|${sc.excludes.join(",")}` : "";
  }

  watch(cx) {
    const key = this.scopeKey();
    const active = currentAgents();
    const agentKey = JSON.stringify(active);
    const changed = agentKey !== this.agentKey;
    const visible = window()?.visible;
    const recheck = shouldRecheckFiles({
      visible, wasVisible: this.visible, probing: this.probing, elapsed: Date.now() - this.lastProbe, active,
    });
    this.visible = visible;
    if (key !== this.key || changed || recheck) {
      this.key = key;
      this.active = active;
      this.agentKey = agentKey;
      this.refresh(cx, changed);
    }
    let finished = false;
    const now = new Map();
    for (const a of agents()) {
      now.set(a.address, a.status);
      if (this.last.get(a.address) === "working" && a.status !== "working") finished = true;
    }
    this.last = now;
    if (finished) cx.timer.after(2500, (cx) => this.refresh(cx, true)); // 파일에 다 쓰인 뒤
  }

  // index: 새로 색인한 뒤 읽는다. 먼저 있는 것을 보여 주고, 색인이 끝나면 한 번 더 읽는다.
  refresh(cx, index) {
    const seq = ++this.seq;
    const sc = this.scope();
    if (!sc || sc.machine) {
      this.items = [];
      this.allHidden = false;
      this.probing = false;
      this.state = "ok";
      cx.notify();
      return;
    }
    this.probing = true;
    this.lastProbe = Date.now();
    cx.spawn(async (cx) => {
      const sessions = await running(this.active);
      if (seq !== this.seq) return;
      this.probing = false;
      const exclude = sessions.filter(a => a.id).flatMap(a => ["--exclude-session", `${a.app}:${a.id}`]);
      const load = async () => {
        const r = await call(["list", "--limit", String(LIMIT), ...scopeArgs(sc, "--folder"), ...exclude]);
        if (seq !== this.seq) return false; // 그 사이 Space가 바뀌었으면 이전 Space의 결과를 남기지 않는다
        if (!r.ok) { this.state = "error"; this.error = r.error ?? "알 수 없는 오류"; }
        else { this.state = "ok"; this.items = r.sessions; this.total = r.total; this.error = ""; this.allHidden = r.all_hidden; }
        cx.notify();
        return true;
      };
      if (!(await load())) return;
      if (!index || this.indexing) return;
      this.indexing = true;
      cx.notify();
      const done = await call(["index"], 600000);
      this.indexing = false;
      if (seq !== this.seq) { this.refresh(cx, false); return; } // 색인 중 Space가 바뀜: 색인은 다시 돌리지 않고 목록만
      if (done.ok && !done.busy && done.changed === 0) { cx.notify(); return; }
      if (!done.ok) { this.state = "error"; this.error = done.error ?? ""; cx.notify(); return; }
      await load();
      cx.notify();
    });
  }

  open(item) {
    findRunning(item.app, item.id, item.folder).then((open) => {
      if (open?.terminal) return run("pane.focus", { terminal: open.terminal }); // 열려 있으면 그 pane으로 간다
      openSearch({ spaceId: activeSpace()?.id, select: { app: item.app, id: item.id } });
    });
  }

  render(cx) {
    const t = theme();
    const rail = narrow();
    const search = h_flex().id("hist-search").size(26).flex_none().items_center().justify_center().rounded(6)
      .text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("대화 검색")
      .on_click(() => openSearch({ spaceId: null }))
      .child(svg(`mods/${MOD}/search.svg`).size(14));
    const header = h_flex().h(41).px(rail ? 0 : 16).pt(14).pb(5).flex_none().items_center()
      .when(rail, (el) => el.justify_center().child(search))
      .when(!rail, (el) => el.justify_between()
        .child(div().text_size(11.5).font_medium().text_color(t.dim).child("History"))
        .child(div().mr(-6).child(search)));
    const root = v_flex().size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border).text_size(13).child(header);
    if (rail) return root;
    const note = (text) => div().px(12).py(4).text_size(12).text_color(t.dim).child(text);
    const sc = this.scope();
    if (sc?.machine) return root.child(note("원격 Space는 이 Mac의 대화만 지원합니다."));
    if (this.state === "error") return root.child(note(`대화 기록을 읽지 못했습니다: ${this.error}`));
    if (this.items.length === 0) {
      return root.child(note(this.state === "loading" || this.indexing ? "대화 기록을 색인하는 중…" : sidebarEmpty(this.allHidden)));
    }
    const rows = this.items.map((s) => {
      const key = `${s.app}:${s.id}`;
      const hot = this.hot === key;
      return h_flex().id(`hist-${key}`).h(28).px(8).gap(8).flex_none().items_center().rounded(8)
        .hover((el) => el.bg(t.hover))
        .on_hover((over, cx) => { if (over ? this.hot !== key : this.hot === key) { this.hot = over ? key : null; cx.notify(); } })
        .on_click(() => this.open(s))
        .child(appIcon(s.app, 14, t.foreground))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(s.title || "(제목 없음)"))
        .child(hot
          ? div().id(`hist-resume-${key}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.muted)
            .hover((el) => el.bg(t.raised).text_color(t.foreground)).tooltip("이어하기")
            .on_click((_e, cx) => { cx.stop_propagation(); resume(s); })
            .child(svg(`mods/${MOD}/resume.svg`).size(13))
          : div().w(34).flex_none().text_size(11).text_color(t.dim).text_right().child(ago(s.updated)));
    });
    if (this.total > LIMIT) {
      rows.push(h_flex().id("hist-more").h(26).px(8).flex_none().items_center().rounded(8).text_size(12).text_color(t.dim)
        .cursor_pointer().hover((el) => el.bg(t.hover).text_color(t.foreground))
        .on_click(() => openSearch({ spaceId: activeSpace()?.id, query: "" }))
        .child(`더보기 (${this.total - LIMIT}개)`));
    }
    return root.child(v_flex().id("hist-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().mode("always").children(rows));
  }
}
