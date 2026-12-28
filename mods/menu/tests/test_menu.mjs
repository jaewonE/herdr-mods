// node --test tests/test_menu.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { commandFor, parseManifest, parseResult, resolveItems, matches } from "../src/herdr-menu/core.js";
import { loadOrig } from "./load-orig.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const fork = parseManifest(read("../../forkAgent/src/agents-fork/menu.json"), "agents-fork");
const resume = parseManifest(read("../../resume/src/resume/menu.json"), "resume");
const items = [...resume.items, ...fork.items];

const labels = {
  "claude.session": "s", "claude.model": "m", "claude.perm": "default", "claude.pid": "12", "claude.started": "now",
};
const terminal = (over = {}) => ({ address: "t1", state: "live", status: "idle", report: { app: "claude-code" }, labels, ...over });
const rows = (t, address = "t1") => resolveItems(items, "agent", { address, terminal: t });
const ids = (t, address) => rows(t, address).map((r) => r.item.id);
const row = (t, id) => rows(t).find((r) => r.item.id === id);

test("manifests are valid", () => {
  assert.deepEqual([...fork.errors, ...resume.errors], []);
  assert.equal(items.length, 4);
});

test("when: which items show", () => {
  assert.deepEqual(ids(terminal()), ["fork.start", "resume.toggle"]);
  for (const app of ["codex", "antigravity", "agy"]) assert.deepEqual(ids(terminal({ report: { app }, labels: {} })), ["resume.toggle"]);
  assert.deepEqual(ids(terminal({ report: undefined, agent: "codex" })), ["resume.toggle"]);
  assert.deepEqual(ids(terminal({ report: { app: "pi" }, labels: {} })), []);
  assert.deepEqual(ids(terminal({ labels: { "fork.parent": "t9" } })), ["fork.report", "fork.stop", "resume.toggle"]);
  assert.deepEqual(ids(terminal({ report: { app: "pi" }, labels: { "fork.parent": "t9" } })), ["fork.report", "fork.stop"]);
  assert.deepEqual(ids(terminal(), "vps/t1"), ["fork.start"]);
  assert.deepEqual(ids(undefined), []);
});

test("fork.start disabled reasons match the old forkReason", async () => {
  const { forkReason } = await loadOrig("/nowhere");
  const variants = [{}, { "claude.session": "" }, { "claude.model": undefined }, { "claude.perm": "x" },
    { "claude.pid": "0" }, { "claude.pid": "a" }, { "claude.started": "" }, { "claude.perm": "bypassPermissions" }];
  let checked = 0;
  for (const state of ["live", "finished"]) {
    for (const status of ["idle", "done", "working", "blocked", "error", null, undefined]) {
      for (const change of variants) {
        const t = terminal({ state, status, labels: { ...labels, ...change } });
        const old = forkReason(t, status, "claude-code");
        const now = row(t, "fork.start");
        assert.equal(now.disabled, old !== null, JSON.stringify({ state, status, change }));
        assert.equal(now.reason, old ?? "", JSON.stringify({ state, status, change }));
        checked++;
      }
    }
  }
  assert.equal(checked, 112);
});

test("fork.report and fork.stop", () => {
  const t = (over) => terminal({ labels: { "fork.parent": "t9" }, ...over });
  assert.equal(row(t({ status: "working" }), "fork.report").reason, "fork가 작업 중입니다");
  assert.equal(row(t({ status: "working" }), "fork.stop").disabled, false);
  assert.equal(row(t(), "fork.report").disabled, false);
  assert.equal(row(t({ state: "finished" }), "fork.stop").disabled, true);
  assert.equal(row(t({ state: "finished" }), "fork.report").disabled, true);
});

test("resume: enable, checked, detail", () => {
  for (const status of ["idle", "done", "working", "blocked", "error"]) assert.equal(row(terminal({ status }), "resume.toggle").disabled, false, status);
  assert.equal(row(terminal({ status: null }), "resume.toggle").reason, "상태 확인 중");
  const off = row(terminal(), "resume.toggle");
  assert.deepEqual([off.checked, off.detail], [false, ""]);
  const on = row(terminal({ labels: { "resume.on": "1", "resume.at": "14:32 재개 예정" } }), "resume.toggle");
  assert.deepEqual([on.checked, on.detail], [true, "14:32 재개 예정"]);
});

test("condition vocabulary", () => {
  const ctx = { address: "t1", terminal: terminal({ labels: { k: "abc" } }) };
  assert.equal(matches({ label: "k", in: ["abc"] }, ctx), true);
  assert.equal(matches({ label: "k", match: "^b" }, ctx), false);
  assert.equal(matches({ label: "none", match: ".*" }, ctx), false);
  assert.equal(matches({ not: { local: false } }, ctx), true);
  assert.equal(matches({ state: "live", status: ["working"] }, ctx), false);
});

test("bad manifests are skipped, good items survive", () => {
  assert.equal(parseManifest("{", "x").errors.length, 1);
  assert.equal(parseManifest('{"version":2,"items":[]}', "x").errors.length, 1);
  const good = { id: "a", context: "agent", label: "A", action: { exec: ["x"] } };
  const bad = [null, { ...good, when: [{ colour: 1 }] }, { ...good, when: [{}] }, { ...good, when: [{ label: "k" }] },
    { ...good, enable: [{ label: "k", match: "(" }] }, { ...good, action: { exec: [] } }, { ...good, order: "1" }];
  const parsed = parseManifest(JSON.stringify({ version: 1, items: [...bad, good] }), "x");
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.errors.length, bad.length);
});

test("order, substitution, results", () => {
  const item = (mod, id, order) => ({ mod, id, order, context: "agent", label: id });
  const sorted = resolveItems([item("b", "a", 5), item("a", "z", 5), item("a", "b", 5), item("z", "z", 1)], "agent", { address: "t1" });
  assert.deepEqual(sorted.map((r) => `${r.item.mod}.${r.item.id}`), ["z.z", "a.b", "a.z", "b.a"]);
  assert.deepEqual(commandFor({ action: { exec: ["{mod}/bin/x", "{address}", "{agent}:{machine}", "{other}"] } },
    { mod: "/m", address: "v/t1", agent: "codex", machine: "v" }), ["/m/bin/x", "v/t1", "codex:v", "{other}"]);
  assert.deepEqual(parseResult({ code: 0, stdout: '{"message":"ok"}\n', stderr: "" }), { ok: true, message: "ok" });
  assert.deepEqual(parseResult({ code: 0, stdout: "noise", stderr: "" }), { ok: true, message: "" });
  assert.deepEqual(parseResult({ code: 1, stdout: '{"error":"안 됨"}', stderr: "trace" }), { ok: false, message: "안 됨" });
  assert.deepEqual(parseResult({ code: 2, stdout: "", stderr: "boom\n" }), { ok: false, message: "boom" });
});
