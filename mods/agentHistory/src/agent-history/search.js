// 검색 화면(터미널 영역의 탭): 전체 키워드 검색, 앱·Space 필터, 대화 보기, 이어하기.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, Scrollbar, ScrollHandle, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { spaces, panes, theme, shared, notify, checking, home, openOverlay, settings, props } from "herdr";
import { APPS, enterAction, appOf, appIcon, ago, stamp, call, scopeArgs, scopeOf, resume, termsOf, pieces, MOD, LIST_DEFAULT, WIDE, GRIP, clampList, dragWidth, appsLabel, appsFrom, interpretRequest, buildQuery, stripInvalid, warnLine } from "./lib.js";

const PAGE = 50; // 목록은 한 번에 50개
const VIEW_PAGE = 40; // 대화는 40개 발화씩
const ROW = 68;
const WIDTH_KEY = "listWidth";
const DEBOUNCE = 200;
const WARN_DELAY = 1000; // 마지막 태그를 쓰는 중이면 입력이 이만큼 멈춘 뒤에 경고를 보인다

const HELP = [
  "태그 (키워드와 섞어 쓰기, 순서 무관)",
  "space:이름  이름이 들어간, 지금 열려 있는 Space",
  "path:~/폴더  그 폴더와 하위 (글자만 쓰면 경로에 포함)",
  "after:2026-12-01  그 날 이후 (그 날 제외)",
  "before:2026-12-26  그 날 이전 (그 날 제외)",
  "date:2026-12-24  그 날 하루 (after·before가 같은 날이어도 같음)",
  "app:claude,chatgpt,gemini",
  "날짜: YYYY-MM-DD · YYYY/MM/DD · YYYYMMDD (after·before는 2026처럼 연도만도 됨, 시간은 안 됨)",
  "빈칸이 있으면 space:\"My Space\"",
  "예) 메뉴 space:CareTrace after:2026-12-01",
].join("\n");

const tilde = (p) => (p && p.startsWith(home()) ? "~" + p.slice(home().length) : p || "");

export default class Search {
  init(_props, cx) {
    this.query = "";
    this.apps = appsFrom(null); // 체크된 앱. 처음에는 모두
    this.spaceId = null; // null: 전체 Space
    this.auto = false;
    this.results = [];
    this.total = 0;
    this.more = false;
    this.loading = false;
    this.error = "";
    this.sel = -1;
    this.current = null; // 보고 있는 대화(목록에 없어도 된다)
    this.view = null; // { messages, total, offset, first_match }
    this.viewLoading = false;
    this.reveal = null; // 대화가 열린 뒤 맨 처음 이동할 발화
    this.page = "list"; // 좁을 때 보이는 쪽
    this.width = 1000;
    this.listHeight = 400;
    this.searchSeq = 0;
    this.viewSeq = 0;
    this.reqN = -1;
    this.pendingSelect = null;
    this.lastChange = 0;
    this.kept = null; // Enter로 지운 태그의 경고(다음 입력까지)
    this.keptValue = null;
    this.dirty = false; // 입력이 바뀌었는데 아직 검색을 시작하지 않았다
    this.picked = false; // 마지막 검색 뒤에 ↑/↓나 클릭으로 직접 고른 항목이 있다
    this.status = null;
    this.drag = null; // 구분선을 끄는 중: { x, w }
    this.hot = false; // 구분선 위에 포인터가 있다
    let saved = NaN;
    try { saved = Number(localStorage.getItem(WIDTH_KEY)); } catch {}
    this.listPref = Number.isFinite(saved) && saved > 0 ? saved : LIST_DEFAULT;
    this.handle = cx.focus_handle();
    this.listScroll = VirtualListScrollHandle.new();
    this.viewScroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "대화 검색" });
    this.input.on("change", (_e, cx) => {
      if (this.keptValue !== null && this.input.value() === this.keptValue) return; // Enter로 지운 결과를 쓴 것: 경고를 남긴다
      this.kept = null;
      this.keptValue = null;
      this.lastChange = Date.now();
      cx.timer.after(WARN_DELAY + 50, (cx) => cx.notify()); // 입력이 멈추면 경고를 보인다
      this.dirty = true;
      this.query = this.input.value();
      this.schedule(cx);
      cx.notify();
    });
    // 한글 조합 중의 Enter는 글자를 확정할 뿐이다. 그 직후(80ms 안)에 오는 submit은 이어하기로 처리하지 않는다.
    this.input.on("submit", (_e, cx) => {
      if (Date.now() - this.lastChange < 80) return;
      const bad = this.parsed().invalid;
      if (bad.length) { // Enter: 유효하지 않은 태그를 입력창에서도 지운다(이어하기로 처리하지 않는다)
        const next = stripInvalid(this.input.value(), bad);
        this.kept = bad.map(warnLine);
        this.keptValue = next;
        this.input.set_value(next);
        this.query = next;
        this.runSearch(cx, false);
        cx.notify();
        return;
      }
      if (enterAction({ dirty: this.dirty, loading: this.loading, picked: this.picked }) === "search") {
        this.query = this.input.value();
        this.runSearch(cx, false);
        return;
      }
      this.resumeSelected(false);
    });
    if (checking()) return;
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
    cx.timer.every(250, (cx) => this.takeRequest(cx));
    cx.timer.every(600, (cx) => this.maybeMore(cx));
    // props로 열면(tab.new {mod, props:{role:"search", query?, apps?, spaceId?, select?}}) 그 값으로 시작한다.
    const p = props() ?? {};
    if (typeof p.query === "string") { this.query = p.query; this.input.set_value(p.query); }
    this.apps = appsFrom(p.apps);
    if (Number.isFinite(p.listWidth)) this.listPref = p.listWidth; // 시험용: 저장하지 않고 이 탭에서만 쓴다
    if (p.spaceId) this.spaceId = p.spaceId;
    this.pendingSelect = p.select ?? null;
    this.reqN = shared("history.request")?.n ?? -1; // 이미 지나간 요청은 다시 적용하지 않는다
    this.runSearch(cx, false);
    this.loadStatus(cx);
  }

  // 검색창 글을 태그와 키워드로 해석한다(Space 태그는 지금 열려 있는 Space만).
  parsed() {
    return buildQuery(this.query, { home: home(), spaces: spaces(), panes: panes() });
  }

  // ---- 밖에서 온 요청(사이드바의 검색 아이콘·더보기·행 클릭)
  takeRequest(cx) {
    const req = shared("history.request");
    if (!req || req.n === this.reqN) return;
    this.reqN = req.n;
    const r = interpretRequest(req, this.apps);
    if (r.spaceId !== undefined) this.spaceId = r.spaceId;
    if (r.apps) this.apps = r.apps;
    if (r.query !== null) { this.query = r.query; this.kept = null; this.keptValue = null; this.input.set_value(r.query); }
    this.pendingSelect = r.select;
    if (r.page) this.page = r.page;
    if (r.focus) this.input.focus();
    this.runSearch(cx, false);
    cx.notify();
  }

  loadStatus(cx) {
    cx.spawn(async (cx) => {
      this.status = await call(["status"]);
      cx.notify();
    });
  }

  schedule(cx) {
    const seq = ++this.searchSeq;
    cx.timer.after(DEBOUNCE, (cx) => {
      if (seq === this.searchSeq) this.runSearch(cx, false);
    });
  }

  // 현재 필터로 검색한다. 늦게 온 이전 결과는 버린다.
  runSearch(cx, append) {
    const seq = ++this.searchSeq;
    if (!append) { this.dirty = false; this.picked = false; }
    const q = this.parsed();
    const apps = q.apps ?? [...this.apps]; // 유효한 app: 태그가 앱 드롭다운보다 우선 (유효하지 않은 태그는 검색에서 빠진다)
    if (apps.length === 0) { // 앱을 모두 끈 상태: 전체 검색으로 바꾸지 않고 비운다
      this.results = []; this.total = 0; this.more = false; this.loading = false; this.error = "";
      this.sel = -1; this.current = null; this.view = null; this.viewSeq++; this.terms = [];
      return;
    }
    const args = ["search", "--limit", String(PAGE), "--offset", String(append ? this.results.length : 0)];
    if (apps.length < APPS.length) for (const a of apps) args.push("--app", a);
    const dropdown = this.spaceId ? spaces().find((s) => s.id === this.spaceId) : null;
    const scope = q.spaceTag ? q.scope : dropdown ? scopeOf(dropdown, panes()) : null; // space: 태그가 Space 드롭다운보다 우선
    if (scope) args.push(...scopeArgs(scope, "--space-folder"));
    for (const path of q.paths) args.push("--path", path);
    for (const [lo, hi] of q.spans) args.push("--span", `${lo ?? ""},${hi ?? ""}`); // 날짜 태그가 해석된 기간들(OR)
    if (this.auto) args.push("--include-auto");
    if (q.keywords) args.push("--", q.keywords);
    this.loading = true;
    cx.spawn(async (cx) => {
      const r = await call(args);
      if (seq !== this.searchSeq) return;
      this.loading = false;
      if (!r.ok) { this.error = r.error ?? "검색하지 못했습니다."; cx.notify(); return; }
      this.error = "";
      this.results = append ? [...this.results, ...r.sessions] : r.sessions;
      this.total = r.total;
      this.more = r.more;
      this.terms = termsOf(q.keywords);
      if (!append) this.chooseAfterSearch(cx);
      cx.notify();
    });
  }

  chooseAfterSearch(cx) {
    const want = this.pendingSelect;
    this.pendingSelect = null;
    let at = -1;
    if (want) at = this.results.findIndex((r) => r.app === want.app && r.id === want.id);
    else if (this.current) at = this.results.findIndex((r) => r.app === this.current.app && r.id === this.current.id);
    if (want && at < 0) { this.sel = -1; this.openSession(want, cx); return; }
    if (at < 0) at = this.results.length ? 0 : -1;
    this.sel = at;
    if (at >= 0) {
      const item = this.results[at];
      if (!this.current || this.current.app !== item.app || this.current.id !== item.id || want) this.openSession(item, cx);
    } else {
      this.current = null;
      this.view = null;
    }
    if (at >= 0) this.listScroll.scroll_to_item(at);
  }

  // 목록 끝 가까이 오면 다음 50개를 읽는다.
  maybeMore(cx) {
    if (!this.more || this.loading) return;
    const o = this.listScroll.offset().y, v = this.listScroll.viewport_size().height, c = this.listScroll.content_size().height;
    if (c > 0 && o + v >= c - ROW * 4) this.runSearch(cx, true);
  }

  // ---- 대화 보기
  openSession(item, cx) {
    const seq = ++this.viewSeq;
    this.current = { app: item.app, id: item.id, title: item.title, folder: item.folder, updated: item.updated, missing: item.missing };
    this.view = null;
    this.viewLoading = true;
    const args = ["show", item.app, item.id, "--limit", String(VIEW_PAGE)];
    const kw = this.parsed().keywords; // 태그 글자는 대화 안 검색어가 아니다
    if (kw) args.push("--query", kw);
    cx.spawn(async (cx) => {
      const r = await call(args);
      if (seq !== this.viewSeq) return;
      this.viewLoading = false;
      if (!r.ok) { this.view = { error: r.error }; cx.notify(); return; }
      this.current = { ...this.current, ...r.session };
      this.view = { messages: r.messages, total: r.total, offset: r.offset, first: r.first_match };
      this.reveal = r.first_match != null ? r.first_match - r.offset : "end"; // 검색어가 없으면 마지막 부분
      cx.notify();
    });
  }

  // 대화를 앞이나 뒤로 더 읽는다.
  moreView(dir, cx) {
    const v = this.view;
    if (!v?.messages || !this.current) return;
    const seq = ++this.viewSeq;
    const offset = dir < 0 ? Math.max(0, v.offset - VIEW_PAGE) : v.offset + v.messages.length;
    const limit = dir < 0 ? v.offset - offset : VIEW_PAGE;
    cx.spawn(async (cx) => {
      const r = await call(["show", this.current.app, this.current.id, "--offset", String(offset), "--limit", String(limit)]);
      if (seq !== this.viewSeq || !r.ok) return;
      this.view = dir < 0
        ? { ...v, messages: [...r.messages, ...v.messages], offset }
        : { ...v, messages: [...v.messages, ...r.messages] };
      cx.notify();
    });
  }

  select(i, cx) {
    if (i < 0 || i >= this.results.length) return;
    this.picked = true;
    this.sel = i;
    this.listScroll.scroll_to_item(i);
    this.openSession(this.results[i], cx);
    if (this.width < WIDE) this.page = "view";
    cx.notify();
  }

  resumeSelected(fork) {
    const item = this.current ?? this.results[this.sel];
    if (item) resume(item, { fork });
  }

  // 구분선: 표시 폭, 끌기, 더블 클릭 복원
  listWidth() { return clampList(this.drag ? this.drag.cur : this.listPref, this.width); }

  saveWidth() {
    try { localStorage.setItem(WIDTH_KEY, String(this.listPref)); } catch {}
  }

  endDrag(cx) {
    if (!this.drag) return;
    this.listPref = this.drag.cur;
    this.drag = null;
    this.saveWidth();
    cx.notify();
  }

  divider(t) {
    const on = this.hot || this.drag;
    return h_flex().id("hist-grip").w(GRIP).h_full().flex_none().justify_center().cursor_ew_resize()
      .on_hover((h, cx) => { this.hot = h; cx.notify(); })
      .on_mouse_down("left", (e, cx) => {
        if (e.click_count >= 2) { this.drag = null; this.listPref = LIST_DEFAULT; this.saveWidth(); cx.notify(); cx.stop_propagation(); return; }
        this.drag = { x: e.position.x, w: this.listWidth(), cur: this.listWidth() };
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().w(1).h_full().bg(on ? t.accent : t.border));
  }

  openAppMenu(cx, bounds) {
    const z = settings().zoom || 1;
    const at = bounds ? { x: bounds.x / z, y: (bounds.y + bounds.height) / z + 2 } : "pointer";
    openOverlay({ mod: MOD, kind: "popup", at, width: 190, height: 12 + APPS.length * 30, props: { role: "appMenu", selected: [...this.apps] } });
  }

  openSpaceMenu(cx, bounds) {
    const z = settings().zoom || 1;
    const at = bounds ? { x: bounds.x / z, y: (bounds.y + bounds.height) / z + 2 } : "pointer";
    openOverlay({ mod: MOD, kind: "popup", at, width: 220, height: Math.min(360, 12 + (1 + spaces().filter((s) => !s.machine).length) * 30), props: { role: "spaceMenu", current: this.spaceId } });
  }

  // ---- 그리기
  // 드롭다운 버튼: 누를 때 버튼 위치를 기억했다가 그 아래에 메뉴를 띄운다.
  dropdown(t, id, label, active, open) {
    let box = null;
    return h_flex().id(id).h(26).flex_1().min_w(0).px(8).gap(4).items_center().rounded(7).text_size(11)
      .border_1().border_color(active ? t.accent : t.border).text_color(active ? t.foreground : t.muted)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (e) => { box = e.bounds ?? null; })
      .on_click((_e, cx) => open(cx, box))
      .child(div().flex_1().min_w(0).truncate().child(label)).child(div().flex_none().child("▾"));
  }

  // 유효하지 않은 태그의 경고. 입력 중(마지막 태그 뒤에 빈칸이 없고 1초가 안 지남)에는 숨기고,
  // Enter로 지운 직후에는 다음 입력까지 무엇이 지워졌는지 남겨 둔다.
  warnings() {
    if (this.kept) return this.kept;
    const settled = /\s$/.test(this.query) || Date.now() - this.lastChange >= WARN_DELAY;
    return settled ? this.parsed().invalid.map(warnLine) : [];
  }

  warnBox(t) {
    const lines = this.warnings();
    if (!lines.length) return div();
    return v_flex().id("hist-warn").mx(10).mb(6).px(8).py(5).gap(2).rounded(6).flex_none()
      .border_1().border_color(t.working).bg(t.working + "1f")
      .children(lines.map((l) => div().text_size(10).text_color(t.foreground).child(l)));
  }

  noSearch() { // 검색을 하지 않는 상태: 태그 오류, 또는 앱을 모두 끄고 app: 태그도 없음
    return this.apps.size === 0 && !this.parsed().appTag;
  }

  filterBar(t) {
    const chosen = this.spaceId ? spaces().find((s) => s.id === this.spaceId) : null;
    const q = this.parsed();
    return v_flex().px(10).pb(6).gap(6)
      .child(h_flex().gap(6)
        .child(this.dropdown(t, "hist-apps", q.appTag ? "앱: 태그" : appsLabel(this.apps), q.appTag || this.apps.size < APPS.length, (cx, b) => this.openAppMenu(cx, b)))
        .child(this.dropdown(t, "hist-space", q.spaceTag ? "Space: 태그" : `Space: ${chosen ? chosen.name : "전체"}`, q.spaceTag || Boolean(chosen), (cx, b) => this.openSpaceMenu(cx, b))))
      .child(h_flex().gap(6).items_center().flex_wrap().justify_between()
        .child(div().text_size(10).text_color(t.dim).child(this.loading ? "검색 중…" : this.noSearch() ? "" : `${this.total}개 대화${q.keywords || q.tagged ? " 일치" : ""}`))
        .child(h_flex().id("hist-auto").h(22).px(4).gap(5).items_center().rounded(6).flex_none().text_size(10).cursor_pointer()
          .text_color(this.auto ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.auto = !this.auto; this.runSearch(cx, false); cx.notify(); })
          .child(div().size(12).rounded(3).flex_none().border_1().border_color(this.auto ? t.accent : t.input).bg(this.auto ? t.accent : t.background)
            .flex().items_center().justify_center().text_size(9).text_color(t.accent_foreground).child(this.auto ? "✓" : ""))
          .child("자동 실행 포함")));
  }

  resultRow(t, r, i) {
    const on = i === this.sel;
    const ex = pieces(r.excerpt);
    return v_flex().h(ROW).px(10).py(7).gap(2).rounded(8).mx(6)
      .when(on, (el) => el.bg(t.selected))
      .child(h_flex().gap(8).items_center()
        .child(appIcon(r.app, 14, t.foreground))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(t.foreground).child(r.title || "(제목 없음)"))
        .child(div().flex_none().text_size(10).text_color(t.dim).child(ago(r.updated))))
      .child(h_flex().gap(6).text_size(10).text_color(t.dim)
        .child(div().flex_none().child(appOf(r.app).label))
        .child(div().flex_1().min_w(0).truncate().child(tilde(r.folder) || "(폴더 모름)"))
        .when(r.missing, (el) => el.child(div().flex_none().text_color(t.blocked).child("원본 삭제됨")))
        .when(r.auto, (el) => el.child(div().flex_none().child("자동"))))
      .child(h_flex().h(15).overflow_hidden().whitespace_nowrap().text_size(10.5).text_color(t.muted)
        .children(ex.map(([text, mark]) => div().flex_none().when(mark, (el) => el.font_semibold().text_color(t.foreground).bg(t.accent + "40").rounded(2)).child(text))));
  }

  listPane(t, wide) {
    const body = this.noSearch()
      ? div().p(12).text_size(11).text_color(t.dim).child("앱을 하나 이상 선택하세요.")
      : this.error
        ? div().p(12).text_size(11).text_color(t.blocked).child(`검색하지 못했습니다: ${this.error}`)
        : this.results.length === 0
          ? div().p(12).text_size(11).text_color(t.dim).child(this.loading ? "검색 중…" : this.indexingNote() ?? "일치하는 대화가 없습니다.")
          : div().flex_1().min_h(0).relative()
            .child(v_virtual_list("hist-results", this.results.length, ROW, (i) => `${this.results[i].app}:${this.results[i].id}`,
              (range) => this.results.slice(range.start, range.end).map((r, k) => this.resultRow(t, r, range.start + k)))
              .size_full().track_scroll(this.listScroll)
              .on_item_click((key, cx) => this.select(this.results.findIndex((r) => `${r.app}:${r.id}` === key), cx)))
            .child(Scrollbar.vertical("hist-results").viewport_from_layout().absolute().inset_0());
    return v_flex().min_h(0).min_w(0).h_full().overflow_hidden()
      .when(wide, (el) => el.w(this.listWidth()).flex_none())
      .when(!wide, (el) => el.flex_1())
      .child(h_flex().px(10).pt(10).pb(6).items_center().flex_none()
        .child(h_flex().h(32).flex_1().min_w(0).px(8).gap(6).items_center().rounded(8).border_1().border_color(t.accent).bg(t.background)
          .child(svg(`mods/${MOD}/search.svg`).size(14).text_color(t.dim))
          .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
          .child(div().id("hist-help").size(16).flex_none().rounded(8).flex().items_center().justify_center().text_size(10)
            .border_1().border_color(t.border).text_color(t.dim).hover((el) => el.text_color(t.foreground).border_color(t.accent))
            .tooltip(HELP).child("?"))))
      .child(this.warnBox(t))
      .child(this.filterBar(t))
      .child(div().h(1).flex_none().bg(t.border))
      .child(body);
  }

  indexingNote() {
    if (this.status?.indexing) return "대화 기록을 색인하는 중입니다. 잠시 뒤 다시 검색하세요.";
    if (this.status?.ok && !this.status.indexed_at) return "아직 색인된 대화가 없습니다. 사이드바가 색인을 시작합니다.";
    return null;
  }

  message(t, m) {
    const mine = m.role === "user";
    const text = TextView.markdown(`hist-m${m.seq}`, m.text).raw_html(false).selectable(true);
    let from = 0;
    const low = m.text.toLowerCase();
    for (const term of this.terms ?? []) {
      const needle = term.toLowerCase();
      for (let at = low.indexOf(needle), n = 0; at >= 0 && n < 50; at = low.indexOf(needle, at + needle.length), n++) text.highlight_range(at, at + needle.length, t.accent + "55");
    }
    return v_flex().gap(4).px(12).py(8).rounded(10).when(mine, (el) => el.bg(t.raised))
      .child(div().text_size(10).font_semibold().text_color(mine ? t.accent : t.muted).child(mine ? "사용자" : appOf(this.current.app).label))
      .child(div().text_size(12).text_color(t.foreground).child(text));
  }

  viewPane(t, cx) {
    const c = this.current;
    const root = v_flex().flex_1().min_w(0).min_h(0).h_full().overflow_hidden()
      .when(this.width < WIDE, (el) => el.child(h_flex().id("hist-back").h(28).px(14).gap(6).items_center().flex_none().text_size(11).text_color(t.muted)
        .cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.page = "list"; cx.notify(); })
        .child(svg(`mods/${MOD}/back.svg`).size(13)).child("목록")));
    if (!c) return root.child(div().p(20).text_size(11).text_color(t.dim).child("왼쪽에서 대화를 고르세요."));
    const button = (id, label, icon, off, run) => h_flex().id(id).h(26).px(10).gap(6).items_center().rounded(7).text_size(11).flex_none()
      .border_1().border_color(t.border).text_color(off ? t.dim : t.foreground)
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => run(cx)))
      .child(svg(`mods/${MOD}/${icon}.svg`).size(13)).child(label);
    const head = v_flex().px(16).pt(4).pb(10).gap(6).flex_none().border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center().child(appIcon(c.app, 16, t.foreground))
        .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().text_color(t.foreground).child(c.title || "(제목 없음)")))
      .child(div().text_size(10.5).text_color(t.dim).truncate().child(`${appOf(c.app).label} · ${tilde(c.folder) || "(폴더 모름)"} · ${stamp(c.updated)}${c.missing ? " · 원본 삭제됨(읽기만 가능)" : ""}`))
      .child(h_flex().gap(8).flex_wrap()
        .child(button("hist-resume", "이어하기", "resume", c.missing, () => resume(c)))
        .when(c.app !== "agy", (el) => el.child(button("hist-fork", "복사본으로 이어하기", "resume", c.missing, () => resume(c, { fork: true }))))
        .child(button("hist-copy", "세션 ID 복사", "copy", false, (cx) => { cx.write_to_clipboard(c.id); notify({ title: "세션 ID를 복사했습니다", body: c.id, level: "success", timeout: 2000 }); })));
    root.child(head);
    if (this.viewLoading || !this.view) return root.child(div().p(16).text_size(11).text_color(t.dim).child(this.viewLoading ? "대화를 읽는 중…" : ""));
    if (this.view.error) return root.child(div().p(16).text_size(11).text_color(t.blocked).child(this.view.error));
    const { messages, total, offset } = this.view;
    const kids = [];
    if (offset > 0) kids.push(div().id("hist-prev").px(12).py(6).text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => this.moreView(-1, cx)).child(`앞의 발화 ${offset}개 더 보기`));
    for (const m of messages) kids.push(this.message(t, m));
    if (offset + messages.length < total) kids.push(div().id("hist-next").px(12).py(6).text_size(11).text_color(t.muted).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => this.moreView(1, cx)).child(`뒤의 발화 ${total - offset - messages.length}개 더 보기`));
    if (this.reveal != null) {
      const last = kids.length - 1;
      this.viewScroll.scroll_to_item(this.reveal === "end" ? last : Math.max(0, this.reveal + (offset > 0 ? 1 : 0)));
      this.reveal = null;
    }
    return root.child(div().flex_1().min_h(0).relative()
      .child(v_flex().id("hist-view").size_full().gap(6).p(10).overflow_y_scrollbar().mode("always").track_scroll(this.viewScroll).children(kids)));
  }

  render(cx) {
    const t = theme();
    const wide = this.width >= WIDE;
    const show = (name) => wide || this.page === name;
    return h_flex().id("hist-root").size_full().min_h(0).overflow_hidden().items_stretch().bg(t.background).text_color(t.foreground).text_size(12)
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const w = size.width / settings().zoom;
        if (Math.abs(w - this.width) > 1) { this.width = w; cx.notify(); }
      })
      // 구분선 끌기: 창 어디서든 따라가고, 왼쪽 버튼이 떼어졌거나 놓으면 끝낸다.
      .on_window_mouse_move((e, cx) => {
        if (!this.drag) return;
        if (e.pressed_button !== "left") { this.endDrag(cx); return; }
        const w = dragWidth(this.drag.w, (e.position.x - this.drag.x) / (settings().zoom || 1), this.width);
        if (w !== this.drag.cur) { this.drag.cur = w; cx.notify(); }
      })
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .on_key_down((e, cx) => {
        if (e.key === "down") this.select(Math.min(this.results.length - 1, this.sel + 1), cx);
        else if (e.key === "up") this.select(Math.max(0, this.sel - 1), cx);
        else if (e.key === "escape") {
          if (!this.input.value()) return;
          this.input.set_value("");
          this.query = "";
          this.schedule(cx);
          cx.notify();
        } else return;
        cx.stop_propagation();
      })
      .when(show("list"), (el) => el.child(this.listPane(t, wide)))
      .when(wide, (el) => el.child(this.divider(t)))
      .when(show("view"), (el) => el.child(this.viewPane(t, cx)));
  }
}
