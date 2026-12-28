// Modified from Herdr's "pane" mod (Apache-2.0, https://github.com/herdrdev/herdr-app). See NOTICE.md.
// A pane's header, for layouts that frame their panes:
//   { "tab": "active", "pane": { "header": { "content": { "mod": "pane-ctx" } } } }
// Shows the program's icon (the app's program table), the agent's name or
// the terminal's title, the folder, and the agent's status; buttons split, zoom and close
// this pane. Props from the app: { pane, terminal }. Click: focus the pane.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, home, layout, terminals } from "herdr";

// Match the first visible tab frame, including the active child of a stack.
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter(child => !child.hidden);
    children = [visible.find(child => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

// Is the terminal's foreground program Claude Code, Codex or Antigravity CLI (agy)? (After the agent exits back to a shell, a ctx label may remain.)
const AGENT_NAMES = ["claude", "codex", "codex.js", "agy"];
const base = (a) => String(a ?? "").split("/").pop();
function isAgentTerminal(t) {
  const argv = t.foreground?.argv;
  if (Array.isArray(argv) && argv.length) return argv.slice(0, 3).some((a) => AGENT_NAMES.includes(base(a)));
  return ["claude-code", "codex", "antigravity"].includes(t.status?.app) || ["claude", "codex", "agy"].includes(t.program?.key);
}

// terminal -> { raw, pid }: which foreground process (pid) a ctx value was first seen under.
// A value that belongs to an older process (agent restarted in the same terminal) stays hidden until a new value arrives.
const seen = new Map();

// ctx label "used/window/compact" (written by contextBar) -> bar spec, or null.
function ctxOf(terminal) {
  const t = terminals().find((x) => x.address === terminal);
  const raw = t?.labels?.ctx;
  if (!raw) { seen.delete(terminal); return null; }
  if (!isAgentTerminal(t)) return null;
  const pid = t.foreground?.pid ?? t.pid;
  const s = seen.get(terminal);
  if (!s || s.raw !== raw) seen.set(terminal, { raw, pid });
  else if (s.pid !== pid) return null;
  const [used, win, compact] = raw.split("/").map(Number);
  if (!(win > 0) || !(used >= 0)) return null;
  const ratio = Math.min(used / win, 1);
  const k = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1000 ? Math.round(n / 1000) + "K" : String(n));
  return { ratio, tick: compact > 0 && compact < win ? compact / win : null, text: `${Math.round(ratio * 100)}% · ${k(used)}/${k(win)}` };
}

export default class Pane extends View {
  init() { this.hovered = false; }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  button(t, id, icon, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane-ctx/${icon}.svg`).size(14));
  }

  render(cx) {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const name = ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const ctx = ctxOf(p.terminal ?? props()?.terminal);
    const cc = ctx && (ctx.ratio >= 0.9 ? t.ansi1 : ctx.ratio >= 0.7 ? t.ansi3 : t.dim);
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, el => el.border_t(1))
      .when(!bottom, el => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(folder(p.cwd)))
      .when(Boolean(ctx), el => el.child(h_flex().flex_none().gap(6).items_center()
        .child(div().relative().w(72).h(4).rounded(2).bg(t.border)
          .child(div().absolute().top(0).left(0).h(4).rounded(2).w(Math.max(2, Math.round(72 * ctx.ratio))).bg(cc))
          .when(ctx.tick !== null, b => b.child(div().absolute().top(-1).left(Math.round(72 * ctx.tick)).w(1).h(6).bg(t.foreground))))
        .child(div().text_size(10.5).text_color(cc).child(ctx.text))))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, el => el
        .child(this.button(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
        .child(this.button(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));
  }
}
