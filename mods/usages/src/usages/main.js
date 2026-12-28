import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, appHome, checking, shared, setShared, theme } from "herdr";
import {
  PING_PROVIDERS, CHIP_W, CHIP_H, CHIP_GAP, HEAD_H, NOTE_H, LINE_GAP, MSG_H, LOADING_H, ERR_H,
  BLOCK_GAP, PANEL_PT, isModelError, openProviders, mergePing, pingLabel, panelHeight,
} from "./ping-panel.js";

const PROVIDERS = [
  ["claude", "Claude", ["5시간", "주간"]],
  ["codex", "Codex", ["5시간", "주간"]],
  ["agy", "agy", null],
];
const CACHE_KEY = "usages.cache";
const PING_KEY = "usages.ping";
const PANEL_KEY = "usages.pingPanel";
const PING_TIMEOUT = 70_000;
const TITLES = Object.fromEntries(PROVIDERS.map(([key, title]) => [key, title]));
const LABELS = Object.fromEntries(PROVIDERS.map(([key, , labels]) => [key, labels]));
const ROW_HEIGHT = 22;
const ROW_GAP = 2;
const AGY_VISIBLE_ROWS = 3;
const AGY_ROWS_HEIGHT = AGY_VISIBLE_ROWS * (ROW_HEIGHT + ROW_GAP) - ROW_GAP;

function two(n) { return String(n).padStart(2, "0"); }

// 오늘이면 `HH:MM 리셋`, 아니면 `M/D HH:MM 리셋` (로컬 시간)
function resetText(epoch) {
  if (!Number.isFinite(epoch)) return "";
  const d = new Date(epoch * 1000), n = new Date();
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const today = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return `${today ? "" : `${d.getMonth() + 1}/${d.getDate()} `}${hm} 리셋`;
}

function script() { return `${appHome()}/mods/usages/usage.py`; }

async function runJson(args, timeout) {
  const r = await exec("/usr/bin/python3", [script(), ...args], { timeout });
  return JSON.parse(r.stdout);
}

function panelState() {
  const p = shared(PANEL_KEY) ?? {};
  return { dismissed: p.dismissed ?? [], editing: p.editing ?? [] };
}

function setPanel(change) {
  setShared(PANEL_KEY, { ...panelState(), ...change });
}

function without(list, key) { return list.filter((k) => k !== key); }

function agoText(at, now) {
  const m = Math.floor(Math.max(0, now - at) / 60000);
  if (m < 1) return "방금 업데이트";
  if (m < 60) return `${m}분 전 업데이트`;
  return `${Math.floor(m / 60)}시간 전 업데이트`;
}

export default class Usages extends View {
  init(_props, cx) {
    this.errors = {};
    this.busy = new Set();
    this.refreshAfterPing = new Set();
    this.pinging = false;
    this.pingShown = new Set(); // providers with a Ping result triggered in this popup session
    this.pingFailed = new Set(); // exec/JSON failure of the last Ping: shown in the header only
    this.pingBusy = new Set(); // single-provider Ping running
    this.selecting = new Set(); // set/reset-ping-model running
    this.closedWhileBusy = new Set(); // × pressed after a single Ping started: keep the block folded
    this.choosing = {}; // provider -> chip id being saved
    this.candidatesBusy = new Set();
    this.candidates = {}; // editing mode: provider -> [{id, label, effort}]
    this.current = {}; // editing mode: provider -> {model, effort, source}
    this.candidatesError = {};
    this.panelError = {};
    if (checking()) return;
    // 문구 갱신용 분 단위 timer. 이 mod는 드롭다운이 열려 있는 동안만 살아 있다.
    cx.timer.every(60_000, (cx) => cx.notify());
    this.refreshAll(cx);
    // The editing list is shared across popup copies; this copy has no candidates yet.
    for (const p of panelState().editing) this.loadCandidates(p, cx);
  }

  // Save → single Ping is one run per provider: `selecting` then `pingBusy`, with no gap between them.
  singleRunning(p) {
    return p === undefined ? this.selecting.size > 0 || this.pingBusy.size > 0
      : this.selecting.has(p) || this.pingBusy.has(p);
  }

  refreshAll(cx) {
    for (const [key, , labels] of PROVIDERS) this.refresh(key, labels, cx);
    cx.notify();
  }

  ping(cx) {
    if (this.pinging || this.singleRunning()) return;
    this.pinging = true;
    this.pingShown.clear();
    this.pingFailed.clear();
    cx.notify();
    cx.spawn(async (cx) => {
      let res = null;
      try {
        res = await runJson(["ping"], PING_TIMEOUT);
        if (!res || typeof res !== "object" || Array.isArray(res)) res = null;
      } catch {
        res = null;
      }
      const fresh = PING_PROVIDERS.filter((p) => res?.[p] && typeof res[p] === "object");
      if (fresh.length) {
        setShared(PING_KEY, mergePing(shared(PING_KEY), Object.fromEntries(fresh.map((p) => [p, res[p]])), Date.now()));
        for (const p of fresh) this.pingShown.add(p);
      }
      // Providers answered this time reopen their block; the rest keep an old model error folded,
      // so a header saying `Ping 실패` never sits next to the previous run's failure block.
      const old = shared(PING_KEY)?.results ?? {};
      const stale = PING_PROVIDERS.filter((p) => !fresh.includes(p));
      for (const p of stale) this.pingFailed.add(p);
      const dismissed = panelState().dismissed.filter((p) => !fresh.includes(p));
      for (const p of stale) if (isModelError(old[p]) && !dismissed.includes(p)) dismissed.push(p);
      setPanel({ dismissed });
      this.pinging = false;
      for (const [key] of PROVIDERS) {
        if (this.busy.has(key)) this.refreshAfterPing.add(key);
      }
      this.refreshAll(cx);
    });
  }

  // Ping one provider again after its model changed. `action` saves the choice first.
  repingWith(p, chipId, args, cx) {
    if (this.pinging || this.singleRunning(p)) return;
    this.selecting.add(p);
    this.closedWhileBusy.delete(p);
    this.choosing[p] = chipId;
    delete this.panelError[p];
    cx.notify();
    cx.spawn(async (cx) => {
      let saved;
      try {
        saved = await runJson(args, 10_000);
      } catch {
        saved = { ok: false, error: "저장 실패" };
      }
      if (!saved?.ok) {
        this.selecting.delete(p);
        this.closedWhileBusy.delete(p);
        this.panelError[p] = saved?.error || "저장 실패";
        delete this.choosing[p];
        cx.notify();
        return;
      }
      this.pingBusy.add(p); // added before `selecting` is cleared so the run never looks idle
      this.selecting.delete(p);
      this.pingFailed.delete(p);
      cx.notify();
      let r = null;
      try {
        r = (await runJson(["ping", p], PING_TIMEOUT))?.[p] ?? null;
      } catch {
        r = null;
      }
      this.pingBusy.delete(p);
      if (!r) this.closedWhileBusy.delete(p);
      delete this.choosing[p];
      delete this.candidates[p];
      delete this.current[p];
      if (!r) {
        this.pingFailed.add(p);
        this.panelError[p] = "Ping 실패";
      } else {
        setShared(PING_KEY, mergePing(shared(PING_KEY), { [p]: r }, Date.now()));
        this.pingShown.add(p);
        const panel = panelState();
        // Success or another kind of failure folds the block; a model error keeps it with new candidates,
        // unless the user closed the block with × while this run was going.
        const closed = this.closedWhileBusy.delete(p);
        const dismissed = without(panel.dismissed, p);
        if (closed && isModelError(r)) dismissed.push(p);
        setPanel({ dismissed, editing: without(panel.editing, p) });
        if (r.status === "success") {
          if (this.busy.has(p)) this.refreshAfterPing.add(p);
          else this.refresh(p, LABELS[p], cx);
        }
      }
      cx.notify();
    });
  }

  choose(p, cand, cx) {
    const args = ["set-ping-model", p, cand.id, ...(cand.effort ? ["--effort", cand.effort] : [])];
    this.repingWith(p, cand.id, args, cx);
  }

  resetModel(p, cx) {
    this.repingWith(p, "__reset__", ["reset-ping-model", p], cx);
  }

  dismiss(p, cx) {
    if (this.singleRunning(p)) this.closedWhileBusy.add(p);
    const panel = panelState();
    const results = shared(PING_KEY)?.results ?? {};
    setPanel({
      dismissed: isModelError(results[p]) && !panel.dismissed.includes(p) ? [...panel.dismissed, p] : panel.dismissed,
      editing: without(panel.editing, p),
    });
    delete this.panelError[p];
    cx.notify();
  }

  toggleEditing(cx) {
    const panel = panelState();
    if (panel.editing.length > 0) {
      setPanel({ editing: [] });
      cx.notify();
      return;
    }
    setPanel({ editing: [...PING_PROVIDERS] });
    for (const p of PING_PROVIDERS) this.loadCandidates(p, cx);
    cx.notify();
  }

  loadCandidates(p, cx) {
    if (this.candidatesBusy.has(p)) return;
    this.candidatesBusy.add(p);
    delete this.candidatesError[p];
    cx.spawn(async (cx) => {
      let res;
      try {
        res = await runJson(["ping-models", p], 30_000);
      } catch {
        res = { ok: false, error: "모델 목록 조회 실패" };
      }
      this.candidatesBusy.delete(p);
      // `current` comes back even when the list fails, so [기본값] still works.
      this.current[p] = res?.current ?? null;
      if (res?.ok) {
        this.candidates[p] = res.candidates ?? [];
      } else {
        this.candidates[p] = [];
        this.candidatesError[p] = res?.error || "모델 목록 조회 실패";
      }
      cx.notify();
    });
  }

  refresh(key, labels, cx) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    delete this.errors[key];
    cx.spawn(async (cx) => {
      let res;
      try {
        res = await runJson([key], 55_000);
      } catch {
        res = { ok: false, error: "조회 실패" };
      }
      this.busy.delete(key);
      if (res && res.ok && Array.isArray(res.rows)) {
        // Each popup has its own localStorage. Keep the last result across popup copies.
        const rows = labels ? res.rows.filter((r) => labels.includes(r.label)) : res.rows;
        setShared(CACHE_KEY, {
          ...shared(CACHE_KEY),
          [key]: { rows, plan: res.plan ?? null, at: Date.now() },
        });
      } else {
        this.errors[key] = (res && res.error) || "조회 실패";
      }
      if (this.refreshAfterPing.delete(key)) this.refresh(key, labels, cx);
      cx.notify();
    });
  }

  row(t, label, r) {
    const pct = r ? Math.max(0, Math.min(100, Number(r.pct) || 0)) : 0;
    const color = pct >= 95 ? t.ansi1 : pct >= 80 ? t.ansi3 : t.accent;
    return h_flex().w_full().h(ROW_HEIGHT).flex_none().gap(8).items_center().text_size(12)
      .when(Boolean(r?.id), (el) => el.id(r.id))
      .child(div().w(86).flex_none().truncate().text_color(t.muted)
        .when(Boolean(r?.id), (el) => el.tooltip(label)).child(label))
      .child(div().flex_1().min_w(0).h(6).rounded(3).bg(t.raised)
        .when(pct > 0, (el) => el.child(div().w(`${pct}%`).h_full().rounded(3).bg(color))))
      .child(div().w(36).h(ROW_HEIGHT).flex_none().flex().items_center().justify_end()
        .text_color(pct >= 80 ? color : t.foreground).child(r ? `${Math.round(pct)}%` : ""))
      .child(div().w(108).h(ROW_HEIGHT).flex_none().flex().items_center().justify_end()
        .text_color(t.dim).text_size(11).child(resetText(r?.reset)));
  }

  agyRows(t, cache) {
    const rows = cache?.rows ?? [];
    const list = v_flex().id("agy-quota-rows").size_full().gap(ROW_GAP);
    if (rows.length > 0) {
      list.children(rows.map((row) => this.row(t, row.label, row)));
    } else if (cache) {
      list.child(div().h(ROW_HEIGHT).flex_none().text_size(12).text_color(t.muted).child("표시할 한도 없음"));
    } else if (this.busy.has("agy")) {
      list.children(Array.from({ length: AGY_VISIBLE_ROWS }, () => this.row(t, "", null)));
    }
    // Reserve the original three-row area so the footer stays put when quotas change.
    return div().w_full().h(AGY_ROWS_HEIGHT).flex_none()
      .child(list.when(rows.length > AGY_VISIBLE_ROWS, (el) => el.overflow_y_scrollbar()));
  }

  section(t, key, title, labels, c, pingResult) {
    const err = this.errors[key] || (this.pingShown.has(key) ? pingResult?.config_warning : null);
    const pingStatus = this.pingBusy.has(key) ? "중…"
      : this.pingFailed.has(key) ? "실패"
      : this.pingShown.has(key) ? pingLabel(pingResult) : null;
    const pingTip = this.pingShown.has(key) && pingResult?.model
      ? `${pingResult.model}${pingResult.effort ? ` (${pingResult.effort})` : ""}` : "";
    const section = v_flex().w_full().flex_none().gap(ROW_GAP)
      .child(h_flex().h(22).flex_none().gap(6).items_center()
        .child(div().flex_none().text_size(12).font_semibold().text_color(t.foreground).child(title))
        .when(Boolean(c?.plan), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(c.plan)))
        .when(Boolean(pingStatus), (el) => el.child(div().id(`ping-status-${key}`).flex_none().text_size(11)
          .text_color(isModelError(pingResult) && !this.pingFailed.has(key) ? t.ansi3 : t.muted)
          .when(Boolean(pingTip), (s) => s.tooltip(pingTip))
          .child(`Ping ${pingStatus}`)))
        .when(this.busy.has(key), (el) => el.child(svg("mods/usages/loader.svg").size(14).flex_none().text_color(t.dim).spin(900)))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(11).text_color(t.dim)
          .child(err ? (c?.rows?.length ? `⚠ ${err} · 이전 값 표시` : `⚠ ${err}`) : "")));
    if (labels === null) return section.child(this.agyRows(t, c));
    return section.children(labels.map((label) => this.row(t, label, c?.rows?.find((r) => r.label === label))));
  }

  chip(t, id, label, tip, { selected = false, disabled = false, busy = false, onClick } = {}) {
    const el = h_flex().id(id).w(CHIP_W).h(CHIP_H).flex_none().gap(4).px(6).items_center().justify_center()
      .rounded(6).text_size(11).tooltip(tip)
      .bg(selected ? (t.selected || t.hover) : t.raised)
      .text_color(selected || disabled ? t.dim : t.foreground);
    if (busy) {
      return el.child(svg("mods/usages/loader.svg").size(12).flex_none().text_color(t.dim).spin(900))
        .child(div().min_w(0).truncate().child("저장 후 Ping 중…"));
    }
    return el.when(!selected && !disabled, (s) => s.cursor_pointer().hover((x) => x.bg(t.hover))
      .on_click((_e, cx) => onClick(cx)))
      .child(div().min_w(0).truncate().child(label));
  }

  // Data for one open block; `render` and the height calculation use the same counts.
  blockData(p, results, panel) {
    const r = results[p];
    // A block the user opened with [모델] stays in editing mode even over a model error.
    const failure = isModelError(r) && !panel.dismissed.includes(p) && !panel.editing.includes(p);
    const current = failure ? { model: r.model, effort: r.effort, source: r.source } : this.current[p] ?? null;
    const loading = !failure && this.candidatesBusy.has(p);
    const candidates = failure ? r.candidates ?? [] : this.candidates[p] ?? [];
    const candidatesError = failure ? r.candidates_error : this.candidatesError[p];
    const canReset = !failure && current?.source === "user";
    const chips = loading ? 0 : candidates.length + (canReset ? 1 : 0);
    return { p, failure, current, loading, candidates, candidatesError, canReset, chips,
      error: Boolean(this.panelError[p]) };
  }

  block(t, b) {
    const { p, failure, current } = b;
    const busy = this.selecting.has(p) || this.pingBusy.has(p);
    const disabled = this.pinging || busy;
    const model = current?.model ?? "?";
    const note = failure
      ? `"${model}" 모델이 없어 Ping할 수 없습니다. 앞으로 사용할 모델:`
      : current ? `현재 ${model}(${current.source === "user" ? "사용자 지정" : "기본값"}). 바꿀 모델:` : "현재 모델 확인 중…";
    const block = v_flex().w_full().flex_none().gap(LINE_GAP)
      .child(h_flex().h(HEAD_H).flex_none().items_center().gap(6)
        .child(div().flex_1().min_w(0).text_size(12).font_semibold().child(TITLES[p]))
        .child(div().id(`ping-panel-close-${p}`).w(HEAD_H).h(HEAD_H).flex_none().flex().items_center()
          .justify_center().rounded(4).text_size(12).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.dismiss(p, cx)).child("×")))
      .child(div().id(`ping-note-${p}`).h(NOTE_H).flex_none().w_full().truncate().text_size(11)
        .text_color(t.muted).tooltip(note).child(note));
    if (b.loading) {
      block.child(h_flex().h(LOADING_H).flex_none().gap(6).items_center().text_size(11).text_color(t.dim)
        .child(svg("mods/usages/loader.svg").size(14).flex_none().spin(900)).child("목록 불러오는 중…"));
    } else if (b.chips === 0) {
      const msg = `후보 없음 — 터미널: usage.py set-ping-model ${p} <모델>`;
      block.child(div().id(`ping-empty-${p}`).h(MSG_H).flex_none().w_full().truncate().text_size(11)
        .text_color(t.ansi3).tooltip(b.candidatesError || msg).child(msg));
    } else {
      const chips = b.candidates.map((c, i) => {
        const selected = !failure && c.id === current?.model;
        return this.chip(t, `ping-pick-${p}-${i}`, c.label || c.id, c.id, {
          selected, disabled, busy: this.choosing[p] === c.id,
          onClick: (cx) => this.choose(p, c, cx),
        });
      });
      if (b.canReset) {
        chips.push(this.chip(t, `ping-reset-${p}`, "기본값", "기본 모델로 되돌리기", {
          disabled, busy: this.choosing[p] === "__reset__", onClick: (cx) => this.resetModel(p, cx),
        }));
      }
      block.child(h_flex().w_full().flex_none().flex_wrap().gap(CHIP_GAP).children(chips));
    }
    if (b.error) {
      block.child(div().h(ERR_H).flex_none().flex().items_center().text_size(11).text_color(t.ansi1)
        .child(`⚠ ${this.panelError[p]}`));
    }
    return block;
  }

  pingPanel(t, blocks) {
    return div().w_full().h(panelHeight(blocks)).flex_none().border_t(1).border_color(t.border)
      .child(v_flex().id("ping-panel").size_full().pt(PANEL_PT).gap(BLOCK_GAP).overflow_y_scrollbar()
        .children(blocks.map((b) => this.block(t, b))));
  }

  render() {
    const t = theme();
    const now = Date.now();
    const cache = shared(CACHE_KEY) ?? {};
    const results = shared(PING_KEY)?.results ?? {};
    const panel = panelState();
    const blocks = openProviders(results, panel).map((p) => this.blockData(p, results, panel));
    const latest = Math.max(0, ...Object.values(cache).map((c) => c?.at ?? 0));
    const pingDisabled = this.pinging || this.singleRunning();
    const editing = panel.editing.length > 0;
    // Strategy A (spike 2026-12-08): the popup has no fixed height and follows this root's content.
    return v_flex().w_full().p(14).gap(10).text_color(t.foreground)
      .children(PROVIDERS.map(([key, title, labels]) => this.section(t, key, title, labels, cache[key], results[key])))
      .child(h_flex().h(24).flex_none().gap(10).items_center()
        .child(div().id("refresh").h(24).px(10).flex().items_center().rounded(6).text_size(12)
          .bg(t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.refreshAll(cx)).child("새로고침"))
        .child(div().id("ping").h(24).px(10).flex_none().flex().items_center().rounded(6).text_size(12)
          .bg(t.raised).text_color(pingDisabled ? t.dim : t.foreground)
          .when(!pingDisabled, (el) => el.hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.ping(cx)))
          .child(this.pinging ? "Ping 중…" : "Ping"))
        .child(div().id("ping-models").h(24).px(10).flex_none().flex().items_center().rounded(6).text_size(12)
          .bg(editing ? (t.selected || t.hover) : t.raised).text_color(t.muted).tooltip("Ping 모델 변경")
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggleEditing(cx)).child("모델"))
        .when(latest > 0, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11)
          .text_color(t.dim).child(agoText(latest, now)))))
      .when(blocks.length > 0, (el) => el.child(this.pingPanel(t, blocks)));
  }
}
