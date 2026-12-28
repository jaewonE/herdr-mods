// node --test tests/test_menu_view.mjs : herdr-menu/main.js를 가짜 호스트에서 그리고 눌러 본다.
// herdr-app check는 첫 화면만 보므로, manifest를 읽은 뒤의 화면과 클릭은 여기서 확인한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync } from "node:fs";

const stub = `
const el = (kind, arg) => new Proxy({ kind, arg, kids: [], on: {}, ids: [] }, { get(node, key, proxy) {
  if (key in node) return node[key];
  if (key === "then") return undefined;
  if (key === "child") return (c) => (node.kids.push(c), proxy);
  if (key === "children") return (c) => (node.kids.push(...c), proxy);
  if (key === "when") return (ok, f) => (ok ? f(proxy) : proxy);
  if (key === "id") return (id) => (node.ids.push(id), proxy);
  if (String(key).startsWith("on_")) return (f) => (node.on[key] = f, proxy);
  return () => proxy;
} });
export class View {}
export const div = () => el("div"), v_flex = () => el("v"), h_flex = () => el("h"), svg = (p) => el("svg", p);
const h = () => globalThis.__host;
export const appHome = () => "/app", theme = () => ({}), terminals = () => h().terminals, props = () => h().props;
export const closeOverlay = (id) => h().closed.push(id), notify = (n) => h().toasts.push(n);
export const exec = async (cmd, args) => (h().execs.push([cmd, ...args]), h().result);
export const exists = async (p) => p in h().files, readFile = async (p) => h().files[p];
export const readdir = async () => ["agents-fork", "resume", "broken", "plain", ".hidden"];
`;
const hooks = `
export async function resolve(specifier, context, next) {
  if (["gpui-kit", "gpui-base", "herdr", "fs/promises"].includes(specifier) && context.parentURL?.endsWith("/main.js"))
    return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(stub)}), shortCircuit: true };
  return next(specifier, context);
}`;
register("data:text/javascript," + encodeURIComponent(hooks));
const { default: HerdrMenu } = await import("../src/herdr-menu/main.js");

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const walk = (node, out = []) => {
  if (typeof node === "string") return out.push({ text: node }), out;
  out.push(node);
  node.kids.forEach((c) => walk(c, out));
  return out;
};
const texts = (tree) => walk(tree).filter((n) => typeof n.text === "string").map((n) => n.text);
const find = (tree, id) => walk(tree).find((n) => n.ids?.includes(id));

async function open(terminal) {
  globalThis.__host = {
    terminals: [terminal], props: { context: "agent", target: { address: terminal.address }, overlay: "o1" },
    closed: [], toasts: [], execs: [], result: { code: 0, stdout: "", stderr: "" },
    files: {
      "/app/mods/agents-fork/menu.json": read("../../forkAgent/src/agents-fork/menu.json"),
      "/app/mods/resume/menu.json": read("../../resume/src/resume/menu.json"),
      "/app/mods/broken/menu.json": "{",
    },
  };
  const tasks = [];
  const cx = { spawn: (f) => tasks.push(f(cx)), notify: () => {} };
  const view = new HerdrMenu();
  view.init(undefined, cx);
  view.render(cx); // 읽기 전
  await Promise.all(tasks);
  return { view, cx, tasks, host: globalThis.__host };
}

const claude = { address: "t1", state: "live", status: "idle", report: { app: "claude-code" },
  labels: { "resume.on": "1", "resume.at": "14:32 재개 예정" } };

test("renders items, reason, check and detail", async () => {
  const { view, cx } = await open(claude);
  const tree = view.render(cx);
  assert.deepEqual(texts(tree), ["fork", "세션 정보 없음 · Claude 재시작 필요", "resume", "14:32 재개 예정"]);
  assert.equal(walk(tree).filter((n) => n.kind === "svg").length, 1);
  assert.equal(find(tree, "mi-agents-fork-fork.start").on.on_click, undefined);
});

test("click runs the action once, closes on success", async () => {
  const { view, cx, tasks, host } = await open(claude);
  host.result = { code: 0, stdout: '{"message":"resume 꺼짐"}', stderr: "" };
  const click = find(view.render(cx), "mi-resume-resume.toggle").on.on_click;
  click({}, cx);
  click({}, cx);
  assert.equal(find(view.render(cx), "mi-resume-resume.toggle").on.on_click, undefined);
  await Promise.all(tasks);
  assert.deepEqual(host.execs, [["/app/mods/resume/bin/resumectl", "toggle", "t1"]]);
  assert.deepEqual(host.closed, ["o1"]);
  assert.deepEqual(host.toasts, [{ title: "resume", body: "resume 꺼짐", level: "info" }]);
});

test("failure warns and keeps the menu open", async () => {
  const { view, cx, tasks, host } = await open(claude);
  host.result = { code: 1, stdout: '{"error":"안 됨"}', stderr: "" };
  find(view.render(cx), "mi-resume-resume.toggle").on.on_click({}, cx);
  await Promise.all(tasks);
  assert.deepEqual(host.closed, []);
  assert.deepEqual(host.toasts, [{ title: "resume", body: "안 됨", level: "warning" }]);
  assert.ok(find(view.render(cx), "mi-resume-resume.toggle").on.on_click);
});

test("empty menu says so", async () => {
  const { view, cx } = await open({ address: "t2", state: "live", status: "idle", report: { app: "pi" }, labels: {} });
  assert.deepEqual(texts(view.render(cx)), ["사용할 수 있는 항목 없음"]);
});
