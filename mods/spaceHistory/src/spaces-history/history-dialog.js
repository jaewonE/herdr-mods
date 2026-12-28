// Space history dialog: spaces where an agent has worked, newest first (shared
// "space.history", written by ./history.js). Up/Down move, Enter opens (Tab too, through a keymap binding: see KEY_CTX),
// Esc closes without opening. An open space is only selected; a closed one is
// opened by space.new and the sidebar copy of this mod puts it at the bottom of
// its machine's block (shared "space.history.pending").
// Not a View: main.js creates it when opened with props {role: "history"} and
// forwards init/render. It must not call recordHistory (the sidebar copy does).

import { div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, run, exec, theme, shared, setShared, props, closeOverlay, notify } from "herdr";
import { firstTerminals, historyKey, historyLabel, matchesLocation, relink } from "./history.js";

const base = (p) => (p || "").replace(/\/+$/, "").split("/").pop() || "~";
const ROW = 40;
const keyOf = (e) => historyKey(e.machine, e.folder);
// Tab is not reliably delivered to on_key_down (it can be taken for focus traversal before
// the handler runs, and the pre-merge code had the same dead branch), so it is bound as a keymap
// action in this dialog's own key context. A binding in a deeper context beats the default.
const KEY_CTX = "SpaceHistoryDialog";
const CHOOSE = "space-history-choose";
let bound = false; // the keymap is the application's: bind once per process, not per init

export default class HistoryDialog {
  init(_props, cx) {
    this.sel = null; // key of the selected entry; null/vanished: the top one
    this.exists = {}; // key -> true | false (absent: not known yet)
    this.checks = {}; // key -> Promise<boolean>, started once per entry
    this.scroll = ScrollHandle.new();
    if (!bound) { cx.bind_keys([{ keystroke: "tab", action: CHOOSE, context: KEY_CTX }]); bound = true; }
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(150, () => this.handle.focus());
  }

  entries() {
    return (shared("space.history") ?? []).slice().sort((a, b) => b.lastActive - a.lastActive);
  }

  // Index of the selected entry in `list`; a vanished or unset one means the top.
  at(list) {
    const i = list.findIndex((e) => keyOf(e) === this.sel);
    return i < 0 ? 0 : i;
  }

  // Does the entry's folder exist (on its machine)? Started once per entry, also for rows added after opening.
  check(e, cx) {
    const k = keyOf(e);
    if (!this.checks[k]) {
      this.checks[k] = e.folder
        ? exec("test", ["-d", e.folder], { on: e.machine ?? undefined }).then((r) => r.code === 0, () => false)
        : Promise.resolve(true);
      cx.spawn(async (cx) => {
        this.exists[k] = await this.checks[k];
        cx.notify();
      });
    }
    return this.checks[k];
  }

  // Prefer the saved id only while its first terminal is still at this path.
  openSpace(e, all, first) {
    const atFolder = (s) => matchesLocation(e, s, first.get(s.id));
    return all.find((s) => s.id === e.space && atFolder(s)) ?? all.find(atFolder);
  }

  choose(e, cx) {
    if (!e) return;
    const overlay = props().overlay;
    const k = keyOf(e);
    // A row whose check hasn't finished is waited for here.
    const go = (ok) => {
      if (!ok) {
        notify({ title: "Folder not found", body: (e.machine ? e.machine + ":" : "") + e.folder, level: "warning" });
        return;
      }
      const entry = (shared("space.history") ?? []).find((row) => keyOf(row) === k) ?? e;
      const all = spaces();
      const first = firstTerminals(all);
      const open = this.openSpace(entry, all, first);
      if (open) {
        run("space.select", { id: open.id });
        relink(entry, open, first.get(open.id));
      } else {
        // spaces-history sees the new space and moves it to the bottom of its machine's block.
        const label = historyLabel(entry);
        setShared("space.history.pending", { machine: entry.machine ?? null, folder: entry.folder, before: all.map((s) => s.id), at: Date.now() });
        run("space.new", { folder: entry.folder || undefined, machine: entry.machine ?? "", ...(label ? { name: label } : {}) });
      }
      closeOverlay(overlay);
    };
    if (this.exists[k] !== undefined) go(this.exists[k]);
    else cx.spawn(async () => go(await this.check(e, cx)));
  }

  move(d, cx) {
    const list = this.entries();
    if (!list.length) return;
    const i = (this.at(list) + d + list.length) % list.length;
    this.sel = keyOf(list[i]);
    this.scroll.scroll_to_item(i);
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const list = this.entries();
    const all = spaces();
    const first = firstTerminals(all);
    list.forEach((e) => this.check(e, cx));
    const at = this.at(list);
    return v_flex().id("space-history").track_focus(this.handle).key_context(KEY_CTX).size_full().min_h(0).p(14).gap(8).bg(t.popover).text_size(13)
      .on_action(CHOOSE, (_ev, cx) => { const l = this.entries(); this.choose(l[this.at(l)], cx); cx.stop_propagation(); })
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") closeOverlay(props().overlay);
        else if (k === "down") this.move(1, cx);
        else if (k === "up") this.move(-1, cx);
        else if (k === "enter") { const l = this.entries(); this.choose(l[this.at(l)], cx); }
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().items_center().px(4)
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Space history"))
        .child(div().id("sh-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay)).child("Esc")))
      .child(list.length === 0
        ? div().flex_1().flex().items_center().justify_center().text_color(t.dim).child("No spaces with an agent yet. Run an agent in a space and it shows up here.")
        : v_flex().id("sh-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).children(list.map((e, i) => {
          const gone = this.exists[keyOf(e)] === false;
          const open = this.openSpace(e, all, first);
          const path = (e.machine ? e.machine + ":" : "") + (e.folder || "~");
          return h_flex().id(`sh-${i}`).flex_none().h(ROW).px(10).gap(12).items_center().rounded(7)
            .when(i === at, (el) => el.bg(t.selected))
            .when(i !== at, (el) => el.hover((s) => s.bg(t.hover)))
            .when(gone, (el) => el.opacity(0.45))
            .on_hover((h, cx) => { if (h && this.sel !== keyOf(e)) { this.sel = keyOf(e); cx.notify(); } })
            .on_click((_ev, cx) => { this.sel = keyOf(e); this.choose(e, cx); })
            .child(div().flex_none().max_w(200).truncate().text_color(t.foreground).child(historyLabel(e) || base(e.folder)))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(path))
            .when(open, (el) => el.child(div().flex_none().px(6).py(1).rounded(4).text_size(11).bg(t.raised).text_color(t.muted).child("열림")));
        })));
  }
}
