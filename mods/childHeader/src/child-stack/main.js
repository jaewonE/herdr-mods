import { View, div, svg, image } from "gpui-kit";
import { appHome, checking, focused, layout, notify, panes, props, readTextFile, run, shared, spaces, terminals, theme, writeTextFile } from "herdr";

const layoutName = "won-way";
const columnId = "child-col";
const limit = 3;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function workerBlock(address) {
  const id = `worker-${address.replace("/", "--")}`;
  return {
    id, type: "column", size: { weight: 1 }, min: 0,
    background: "background", border: { width: 1, color: "border" }, radius: 8,
    children: [
      { id: `${id}-header`, type: "block", size: { px: 30 },
        content: { mod: "child-stack", props: { address } } },
      { id: `${id}-terminal`, type: "block", min: 0, content: { terminal: address } },
    ],
  };
}

export default class ChildStack extends View {
  init() {
    this.anchorByTab = new Map();
    this.queued = false;
  }

  snapshot() {
    const tab = spaces().find(space => space.active)?.tabs.find(tab => tab.active)?.id;
    if (!tab) return { workers: [] };

    const focus = focused();
    const allPanes = panes();
    const live = terminals().filter(terminal => terminal.state === "live");
    const byAddress = new Map(live.map(terminal => [terminal.address, terminal]));
    const inTab = allPanes.filter(pane => pane.tab === tab && byAddress.has(pane.terminal));
    const inTabAddresses = new Set(inTab.map(pane => pane.terminal));
    const candidates = inTab.filter(pane => !inTabAddresses.has(byAddress.get(pane.terminal).parent));
    const anchor = candidates.find(pane => pane.pane === focus?.pane)
      ?? candidates.find(pane => pane.terminal === this.anchorByTab.get(tab))
      ?? candidates.find(pane => live.some(terminal => terminal.parent === pane.terminal))
      ?? candidates.find(pane => pane.program?.agent)
      ?? candidates[0];
    if (!anchor) return { workers: [] };
    this.anchorByTab.set(tab, anchor.terminal);

    const shownAsPane = new Set(allPanes.map(pane => pane.terminal));
    const workers = live.filter(terminal =>
      terminal.parent === anchor.terminal && !shownAsPane.has(terminal.address)
    ).sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0) || a.address.localeCompare(b.address));
    return { anchor, focus, workers };
  }

  change() {
    if (shared("layout") !== layoutName) return null;
    const tree = layout();
    const column = find(tree, columnId);
    if (!column) return null;
    const { workers, focus, anchor } = this.snapshot();
    const isActive = worker => ["working", "blocked"].includes(worker.status?.state ?? worker.status);
    // Active workers first (newest first), then the newest stopped ones fill the free places.
    const picked = new Set([
      ...workers.filter(isActive).reverse(),
      ...workers.filter(worker => !isActive(worker)).reverse(),
    ].slice(0, limit));
    // Shown in start order, so places don't jump around as statuses change.
    const desired = workers.filter(worker => picked.has(worker)).map(worker => worker.address);
    const current = column.children.map(child => child.children?.[1]?.content?.terminal);
    const hidden = desired.length === 0;
    return { column, current, desired, hidden, focus, anchor, total: workers.length,
      dirty: Boolean(column.hidden) !== hidden
        || current.length !== desired.length || current.some((address, i) => address !== desired[i]) };
  }

  async reconcile() {
    const path = `${appHome()}/layouts/${layoutName}.json`;
    const next = this.change();
    if (!next?.dirty) return;
    const attempt = JSON.stringify([next.current, next.column.hidden, next.desired]);
    if (this.attempt === attempt) return;
    this.attempt = attempt;
    // layout.set resets the saved clicks in 0.1.16. An atomic file edit lets
    // Herdr merge this one changed column with the current click state.
    try {
      const before = await readTextFile(path);
      const current = this.change();
      if (!current?.dirty || JSON.stringify(current.desired) !== JSON.stringify(next.desired)) return;
      const root = JSON.parse(before);
      const column = find(root, columnId);
      if (!column || column.type !== "column") throw new Error("Child terminal column is missing");
      column.children = current.desired.map(workerBlock);
      column.hidden = current.hidden;
      const after = `${JSON.stringify(root, null, 2)}\n`;
      if (before === after) return;
      if (current.anchor && current.focus && !current.focus.pane
          && current.current.includes(current.focus.terminal) && !current.desired.includes(current.focus.terminal)) {
        run("pane.focus", { pane: current.anchor.pane });
      }
      await writeTextFile(path, after, before);
    } catch (error) {
      notify({ title: "Could not arrange child terminals", body: String(error), level: "error" });
    }
  }

  render(cx) {
    const t = theme();
    const address = props()?.address;
    if (address) {
      const terminal = terminals().find(terminal => terminal.address === address);
      const program = terminal?.program;
      const status = terminal?.status?.state ?? terminal?.status;
      const name = ((program?.agent || program?.shell) && program.name) || terminal?.title || program?.name || "shell";
      const pic = program?.icon
        ? (program.tint ? svg(program.icon).size(14).flex_none().text_color(t.dim) : image(program.icon).w(14).h(14).flex_none())
        : null;
      const label = terminal?.name ? `${terminal.name} ${address}` : address;
      return div().id(`header-${address}`).size_full().flex().items_center().gap(8).px(10)
        .bg(t.background).border_b(1).border_color(t.border).text_size(12)
        .on_click(() => run("pane.focus", { terminal: address }))
        .when(Boolean(pic), el => el.child(pic))
        .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
        .child(div().flex_1().truncate().text_color(t.dim).child(label))
        .when(status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(status === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
        .when(status === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)));
    }

    const next = checking() ? null : this.change();
    if (!next?.dirty) this.attempt = null;
    const attempt = next?.dirty ? JSON.stringify([next.current, next.column.hidden, next.desired]) : null;
    if (attempt && attempt !== this.attempt && !this.queued) {
      this.queued = true;
      cx.spawn(async (cx) => {
        try { await this.reconcile(); }
        finally { this.queued = false; cx.notify(); }
      });
    }
    return div().size_full().flex().items_center().justify_end().px(9)
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
      .when(next?.total > 0, el => el.child(`Workers ${next.desired.length}/${next.total}`));
  }
}
