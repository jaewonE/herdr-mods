// Modified from Herdr's "tabs" mod (Apache-2.0, https://github.com/herdrdev/herdr-app). See NOTICE.md.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { agents, appHome, checking, exec, spaces, panes, terminals, run, openOverlay, theme, window, shared, layout, settings } from "herdr";

const timeKey = "agent-work-time";
const checkpointMs = 15_000;

function leadPanes(paneList) {
  const leads = new Map();
  for (const pane of paneList) {
    const current = leads.get(pane.tab);
    if (!current || (!current.program?.agent && pane.program?.agent)) leads.set(pane.tab, pane);
  }
  return leads;
}

function turnCompleted(target) {
  const event = target.event;
  // A completion can reach disk before the Core stops reporting working.
  // On the next working cycle the same record is older than that cycle.
  return event?.type === "task_complete" && Number.isSafeInteger(event.duration_ms) && event.duration_ms >= 0
    && event.at >= target.workingSince && event.turn_id !== target.priorTurn;
}

function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  const remainder = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${minutes}:${remainder}` : `${minutes}:${remainder}`;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.elapsed = new Map();
    this.started = new Map();
    this.finished = new Set();
    this.rollouts = new Map();
    this.rolloutPending = false;
    this.lastCheckpoint = Date.now();
    this.preview = checking();
    if (this.preview) return;
    try {
      const saved = JSON.parse(localStorage.getItem(timeKey) ?? "{}");
      for (const [id, ms] of Object.entries(saved ?? {})) {
        if (Number.isFinite(ms) && ms > 0) this.elapsed.set(id, ms);
      }
    } catch { /* An unreadable checkpoint starts empty. */ }
    cx.timer.every(1000, (cx) => {
      const now = Date.now();
      const wasVisible = this.visibleTimer;
      const allSpaces = spaces();
      const shown = allSpaces.find(space => space.active)?.tabs ?? [];
      this.syncTimes(shown, now);
      this.syncRolloutTargets(allSpaces, panes(), now);
      this.pollRollouts(cx);
      if (this.started.size && now - this.lastCheckpoint >= checkpointMs) this.saveTimes(now);
      if (wasVisible || this.visibleTimer) cx.notify();
    });
  }

  duration(id, now) {
    const start = this.started.get(id);
    return (this.elapsed.get(id) ?? 0) + (start === undefined ? 0 : Math.max(0, now - start));
  }

  tabTimer(id, now) {
    const target = this.rollouts.get(id);
    const event = target?.event;
    if (event) {
      const { type, at } = event;
      const complete = turnCompleted(target);
      const running = type === "task_started" && target.state !== "rest" && at >= target.restAt;
      if (complete || running) {
        const start = complete ? at - event.duration_ms : at;
        const end = complete ? at : now;
        const paused = target.pauses.reduce((sum, [from, to]) =>
          sum + Math.max(0, Math.min(end, to ?? now) - Math.max(start, from)), 0);
        return { duration: Math.max(0, end - start - paused), timing: running && target.state === "working", known: true };
      }
    }
    return { duration: this.duration(id, now), timing: this.started.has(id) };
  }

  syncRolloutTargets(allSpaces, paneList, now) {
    if (this.preview || window()?.platform !== "macos") return;
    const leads = leadPanes(paneList);
    const busyPeers = new Set(paneList.filter(pane => pane !== leads.get(pane.tab)
      && (pane.status === "working" || pane.status === "blocked")).map(pane => pane.tab));
    const local = new Map(terminals().map(term => [term.address, term]));
    const next = new Map();
    for (const space of allSpaces) {
      if (space.machine != null) continue;
      for (const tab of space.tabs) {
        const lead = leads.get(tab.id);
        if (lead?.program?.key !== "codex" || busyPeers.has(tab.id)) continue;
        const term = local.get(lead.terminal);
        const pid = term?.foreground?.pid;
        if (!Number.isSafeInteger(pid) || pid <= 0 || !lead.status) continue;
        const argv = term.foreground.argv;
        if (Array.isArray(argv) && argv.length && !argv.slice(0, 3).some(arg =>
          ["codex", "codex.js"].includes(String(arg).split("/").pop()))) continue;

        const state = ["working", "blocked"].includes(lead.status) ? lead.status : "rest";
        const previous = this.rollouts.get(tab.id);
        const target = previous?.pid === pid && previous.terminal === lead.terminal ? previous : {
          pid, terminal: lead.terminal, workingSince: state === "rest" ? 0 : tab.working_since ?? now, restAt: 0, pauses: [],
        };
        if (state === "working" && target.state === "working" && tab.working_since > target.workingSince) {
          target.workingSince = tab.working_since;
        }
        if (target.state !== state) {
          if (state === "rest" && target.state) {
            // The next queued turn can start before the Core reports done.
            target.restAt = turnCompleted(target) ? target.event.at : tab.changed_at ?? now;
          }
          if (state !== "rest" && target.state === "rest") {
            target.workingSince = tab.working_since ?? now;
            target.priorTurn = target.event?.type === "task_complete" && target.event.at <= target.restAt
              ? target.event.turn_id : target.lastRestTurn;
          }
          if (target.state === "blocked") target.pauses[target.pauses.length - 1][1] = now;
          if (state === "blocked") target.pauses.push([now, null]);
          target.state = state;
        }
        next.set(tab.id, target);
      }
    }
    this.rollouts = next;
  }

  pollRollouts(cx) {
    if (this.rolloutPending || !this.rollouts.size) return;
    const requested = this.rollouts;
    const pids = [...new Set([...requested.values()].map(target => String(target.pid)))];
    this.rolloutPending = true;
    cx.spawn(async (cx) => {
      let events = {};
      try {
        const result = await exec("/usr/bin/python3", [`${appHome()}/mods/tabs-with-timer/codex-rollout.py`, ...pids],
          { timeout: 900 });
        if (result.code === 0) events = JSON.parse(result.stdout) ?? {};
      } catch { /* The Core timer covers unavailable rollout data. */ }
      this.rolloutPending = false;
      const now = Date.now();
      this.syncRolloutTargets(spaces(), panes(), now);
      let changed = false;
      let checkpoint = false;
      for (const [id, target] of requested) {
        if (this.rollouts.get(id) !== target) continue;
        const event = events[target.pid];
        const at = Date.parse(event?.timestamp);
        const latest = Number.isFinite(at) && at <= now ? { ...event, at } : null;
        const previous = target.event;
        if (latest?.at !== previous?.at || latest?.turn_id !== previous?.turn_id || latest?.type !== previous?.type
          || latest?.duration_ms !== previous?.duration_ms) {
          target.event = latest;
          changed = true;
          if (latest) {
            const start = latest.at - (latest.duration_ms ?? 0);
            target.pauses = target.pauses.filter(([, end]) => end == null || end > start);
          }
        }
        if (target.state === "rest" && turnCompleted(target) && !this.started.has(id)) {
          target.lastRestTurn = target.event.turn_id;
          const { duration } = this.tabTimer(id, now);
          if (this.elapsed.get(id) !== duration) {
            this.elapsed.set(id, duration);
            checkpoint = true;
          }
        }
      }
      if (checkpoint) this.saveTimes(now);
      if (changed) cx.notify();
    });
  }

  saveTimes(now) {
    const ids = new Set([...this.elapsed.keys(), ...this.started.keys()]);
    localStorage.setItem(timeKey, JSON.stringify(Object.fromEntries(
      [...ids].map(id => [id, this.duration(id, now)])
    )));
    this.lastCheckpoint = now;
  }

  syncTimes(shown, now) {
    if (this.preview) return;
    // A blocked agent can outrank a working one in the tab's summary.
    const all = agents();
    const working = new Set(all.filter(agent => agent.status === "working").map(agent => agent.tab));
    const blocked = new Set(all.filter(agent => agent.status === "blocked").map(agent => agent.tab));
    // A tab whose agent finished (done/idle) starts its next run from zero;
    // a blocked one (waiting on approval) keeps counting the same run.
    for (const agent of all) {
      if ((agent.status === "done" || agent.status === "idle") && !working.has(agent.tab) && !blocked.has(agent.tab)) {
        this.finished.add(agent.tab);
      }
    }
    let stopped = false;
    for (const id of this.started.keys()) {
      if (working.has(id)) continue;
      this.elapsed.set(id, this.duration(id, now));
      this.started.delete(id);
      stopped = true;
    }
    for (const id of working) {
      if (this.started.has(id)) continue;
      if (this.finished.delete(id)) {
        this.elapsed.delete(id);
        stopped = true;
      }
      this.started.set(id, now);
    }
    this.visibleTimer = shown.some(tab => working.has(tab.id));
    if (stopped) this.saveTimes(now);
  }

  close() {
    if (!this.preview && this.started.size) this.saveTimes(Date.now());
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render() {
    const t = theme();
    const allSpaces = spaces();
    const space = allSpaces.find(p => p.active);
    const shown = space?.tabs ?? [];
    const now = Date.now();
    this.syncTimes(shown, now);
    const paneList = panes();
    const leads = leadPanes(paneList);
    this.syncRolloutTargets(allSpaces, paneList, now);
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = leads.get(c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const { timing, duration, known } = this.tabTimer(c.id, now);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(timing || duration > 0 || known, el => el.child(div().flex_none().text_size(11)
          .text_color(timing ? t.working : t.muted).child(formatDuration(duration))))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
        }).child(svg(icon).size(14)).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
      .child(h_flex().id("usages-button").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(t.chrome).text_color(t.muted).hover(s => s.bg(t.hover))
        // The press records where the button is so the dropdown opens right under it.
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.usagesBounds = e.bounds ?? null; })
        .on_click(() => {
          const b = this.usagesBounds, width = 400;
          // No height: the popup follows the content, which grows when the Ping model panel opens.
          openOverlay({ mod: "usages", kind: "popup", width,
            at: b ? { x: Math.max(8, b.x + b.width - width), y: b.y + b.height + 4 } : "pointer" });
        }).child(svg("mods/usages/gauge.svg").size(14)).child("Usages"))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-with-timer/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-with-timer/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-with-timer/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
