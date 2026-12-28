// Records which spaces have had an agent working in them (agents() = terminals
// reporting status over OSC 7501) into shared "space.history":
//   [{ v, machine, folder, name, space, label, labelVerified, lastActive }] oldest first, at most MAX.
// Also places a space opened from the history dialog (history-dialog.js) at the bottom of its
// machine's block (shared "space.history.pending", see placePending()).
// Called from the spaces-history sidebar render() (not from the dialog copy); keep it cheap and quiet:
// setShared re-renders every mod, so it is called only when the content changes.
import { agents, spaces, panes, home, hc, shared, setShared, run } from "herdr";

const KEY = "space.history";
const PENDING = "space.history.pending";
const MAX = 100;
const THROTTLE = 60000;
const PENDING_TTL = 10000;

// Per module instance: agent addresses already looked at, when each agent was
// last recorded (throttle per agent, so a capped-out entry is not rewritten at
// once either), and agents whose folder is being looked up now.
const seen = new Set();
const wrote = new Map();
const busy = new Set();
let started = false;
const VERSION = 2; // entries without it recorded the shell's folder, not the agent's: dropped

export function historyKey(machine, folder) {
  return JSON.stringify([machine ?? null, folder]);
}

// The launch folder is useful for recording fallbacks and identifying a new space.
// A running space's current location comes from its first terminal.
function spaceFolder(s) {
  return s.folder || (s.machine ? "" : home());
}

export function firstTerminals(all) {
  const byTab = new Map();
  for (const pane of panes()) {
    if (pane.terminal && !byTab.has(pane.tab)) byTab.set(pane.tab, pane);
  }
  return new Map(all.map((s) => [s.id, s.tabs.map((tab) => byTab.get(tab.id)).find(Boolean)]));
}

export function matchesLocation(e, s, first) {
  return (s.machine ?? null) === (e.machine ?? null) && Boolean(first?.cwd) && first.cwd === e.folder;
}

// A closed v2 row keeps its name only once we know it belonged to that path.
export function historyLabel(e) {
  return e?.labelVerified ? e.label : null;
}

const base = (p) => (p || "").replace(/\/+$/, "").split("/").pop() || "~";
const isAgent = (pane) => Boolean(pane.status || pane.program?.agent);

// Herdr's first pane cwd can follow an agent in front of a shell in a different
// folder. Without a shell lookup, only trust that agent's cwd for naming if the
// row also agrees with the launch folder. Navigation still uses the live cwd.
function canSyncName(e, s, first) {
  return !isAgent(first) || spaceFolder(s) === e.folder;
}

function withLabel(e, label) {
  return { ...e, label, labelVerified: Boolean(label) };
}

function bind(e, s, label) {
  return withLabel({ ...e, space: s.id }, label);
}

// Where the agent itself works: its process's folder (hc get .foreground.cwd).
// The terminal's cwd can differ (a shell in A that started `claude` from B).
async function agentLocation(a, s) {
  try {
    const r = await hc(["get", a.address, "--json"]);
    const t = JSON.parse(r.stdout);
    return { folder: t?.foreground?.cwd || t?.cwd || spaceFolder(s), shell: t?.cwd };
  } catch {
    return { folder: spaceFolder(s) };
  }
}

function save(entries) {
  const old = shared(KEY) ?? [];
  const list = old.filter((e) => e.v === VERSION);
  const index = new Map(list.map((e, i) => [historyKey(e.machine, e.folder), i]));
  for (const entry of entries) {
    const k = historyKey(entry.machine, entry.folder);
    if (index.has(k)) {
      const i = index.get(k);
      if (list[i].lastActive > entry.lastActive) continue;
      list[i] = entry.space ? entry : withLabel(entry, historyLabel(list[i]));
    } else { index.set(k, list.length); list.push(entry); }
  }
  list.sort((a, b) => a.lastActive - b.lastActive);
  const next = list.slice(-MAX);
  if (JSON.stringify(next) !== JSON.stringify(old)) setShared(KEY, next);
}

// An explicit name follows its linked row while the space is at that row's path.
function syncLabels(byId, first) {
  const old = shared(KEY) ?? [];
  const repaired = new Set();
  const next = old.map((e) => {
    const s = e.space && byId.get(e.space);
    if (!s) return e;
    const pane = first.get(s.id);
    if (!matchesLocation(e, s, pane)) return e;
    if (canSyncName(e, s, pane)) {
      const label = s.named ? s.name : null;
      if ((e.label ?? null) === label && (!label || e.labelVerified)) return e;
      return withLabel(e, label);
    }
    // Old v2 writers could attach a named space to an unrelated project row.
    // Preserve its activity timestamp and leave previously verified names intact.
    if (e.labelVerified === undefined && e.label && spaceFolder(s) !== e.folder) {
      repaired.add(historyKey(e.machine, e.folder));
      return withLabel({ ...e, space: null }, null);
    }
    return e;
  });
  if (next.some((e, i) => e !== old[i])) setShared(KEY, next);
  return repaired;
}

export function recordHistory(cx) {
  const all = spaces();
  const first = firstTerminals(all);
  placePending(all, first);
  const ag = agents();
  // First render: what is already running counts as seen, not as new.
  const fresh = started ? ag.filter((a) => !seen.has(a.address)).map((a) => a.address) : [];
  if (!started && (shared(KEY) ?? []).some((e) => e.v !== VERSION)) save([]);
  started = true;
  ag.forEach((a) => seen.add(a.address));
  const byId = new Map(all.map((s) => [s.id, s]));
  const repaired = syncLabels(byId, first);
  const now = Date.now();
  const todo = [];
  for (const a of ag) {
    if (!(a.status === "working" || fresh.includes(a.address))) continue;
    const s = byId.get(a.space);
    if (!s || busy.has(a.address)) continue;
    if (now - (wrote.get(a.address) ?? 0) < THROTTLE) continue;
    wrote.set(a.address, now);
    busy.add(a.address);
    todo.push([a, s]);
  }
  if (!todo.length || !cx) return;
  cx.spawn(async () => {
    const activity = [];
    for (const [a, s] of todo) {
      const { folder, shell } = await agentLocation(a, s);
      busy.delete(a.address);
      const machine = s.machine ?? null;
      if (repaired.has(historyKey(machine, folder))) continue;
      activity.push({ a, shell, entry: { v: VERSION, machine, folder, name: base(folder), space: null, label: null, labelVerified: false, lastActive: now } });
    }
    if (!activity.length) return;
    // hc awaits can cross a pane move or rename. Validate against the current window.
    const current = spaces();
    const currentById = new Map(current.map((s) => [s.id, s]));
    const currentFirst = firstTerminals(current);
    const currentAgents = new Map(agents().map((a) => [a.address, a]));
    save(activity.map(({ a, shell, entry }) => {
      const s = currentById.get(currentAgents.get(a.address)?.space);
      const pane = s && currentFirst.get(s.id);
      if (!s || !matchesLocation(entry, s, pane)) return entry;
      // When this agent drives the first pane's live cwd, verify its shell too.
      const inFirst = pane.pane === a.pane;
      if (inFirst ? shell !== entry.folder : !canSyncName(entry, s, pane)) return entry;
      return bind(entry, s, s.named ? s.name : null);
    }));
  });
}

// The dialog writes {machine, folder, before: [ids], at} and calls space.new.
// The new space is the one id not in `before` whose machine and folder match the request.
let moved = null;
function placePending(all, first) {
  const p = shared(PENDING);
  if (!p) return;
  if (Date.now() - p.at > PENDING_TTL) { moved = null; setShared(PENDING, null); return; }
  const made = all.find((s) => !p.before.includes(s.id) && spaceFolder(s) === p.folder && matchesLocation(p, s, first.get(s.id)));
  if (!made || moved === p.at) return;
  moved = p.at;
  // space.move counts from 1 over the whole list; the block's last place.
  let last = 0;
  all.forEach((s, i) => { if ((s.machine ?? null) === (made.machine ?? null)) last = i + 1; });
  if (all.findIndex((s) => s.id === made.id) + 1 !== last) run("space.move", { id: made.id, index: last });
  setShared(PENDING, null);
  relink(p, made, first.get(made.id));
}

// A reopened space gets a new id: point the entry at it, so renaming it updates the entry.
export function relink(entry, s, first) {
  if (!matchesLocation(entry, s, first)) return;
  const k = historyKey(entry.machine, entry.folder);
  const old = shared(KEY) ?? [];
  const next = old.map((e) => {
    if (historyKey(e.machine, e.folder) !== k) return e;
    const label = canSyncName(e, s, first) ? (s.named ? s.name : null) : historyLabel(e);
    if (e.space === s.id && (e.label ?? null) === label && (!label || e.labelVerified)) return e;
    return bind(e, s, label);
  });
  if (next.some((e, i) => e !== old[i])) setShared(KEY, next);
}
