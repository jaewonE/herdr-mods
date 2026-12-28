// node --test tests/test_fork_action.mjs : 기존 JS와 fork-action.py가 같은 hc 호출을 하는지 비교한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadOrig } from "./load-orig.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const appHome = mkdtempSync(join(tmpdir(), "fork-app-"));
const mod = join(appHome, "mods/agents-fork");
mkdirSync(join(appHome, "mods"), { recursive: true });
cpSync(join(here, "../../forkAgent/src/agents-fork"), mod, { recursive: true, filter: (s) => !s.endsWith(".d.ts") });
const bin = mkdtempSync(join(tmpdir(), "fork-bin-"));
cpSync(join(here, "fixtures/fake-hc"), join(bin, "hc"));

const labels = { "claude.session": "sess", "claude.model": "claude-opus-5-5", "claude.perm": "default", "claude.pid": "77",
  "claude.started": "Tue Dec 15 13:00:00 2026", "claude.effort": "high" };
const parent = (over = {}) => ({ address: "t5", state: "live", status: { app: "claude-code", state: "idle" }, labels,
  title: "  \u0007​ 긴 제목 {{NAME}} 😀".padEnd(90, "x") + "\u0001\u0002 ", cwd: "/start", foreground: { pid: 77, cwd: "/work" }, ...over });

// 같은 터미널 목록으로 한 번 실행하고 hc 호출과 오류를 돌려준다.
async function run(which, action, address, terminals) {
  const dir = mkdtempSync(join(tmpdir(), "fork-hc-"));
  writeFileSync(join(dir, "terminals.json"), JSON.stringify(terminals));
  let error = null;
  if (which === "js") {
    const orig = await loadOrig(appHome, { hc: join(bin, "hc"), vars: { FAKE_HC_DIR: dir } });
    try {
      await (action === "start" ? orig.forkAgent(address) : orig.actOnFork(address, action));
    } catch (e) {
      error = e.message;
    }
  } else {
    const result = spawnSync(join(mod, "bin/fork-action.py"), [action, address],
      { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_HC_DIR: dir, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8" });
    if (result.status !== 0) error = JSON.parse(result.stdout).error;
  }
  let calls = [];
  try {
    calls = readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  } catch {}
  rmSync(dir, { recursive: true });
  return { calls, error };
}

async function same(action, address, terminals) {
  const js = await run("js", action, address, terminals);
  const py = await run("py", action, address, terminals);
  assert.deepEqual(py, js);
  return py;
}

test("fork start: same hc run argv", async () => {
  const others = [{ address: "t8", state: "finished", name: "fork-t5-3", labels: {} }, { address: "vps/t9", state: "live", name: "fork-t5-9", labels: {} }];
  const { calls, error } = await same("start", "t5", [parent(), ...others]);
  assert.equal(error, null);
  const argv = calls.at(-1);
  assert.equal(argv[0], "run");
  assert.ok(argv.includes("fork-t5-4") && argv.includes("--no-notify") && argv.includes("manual"));
  assert.deepEqual(calls.map((c) => c[0]), ["get", "ls", "get", "run"]);
});

test("fork start: remote parent, no effort, empty title, start cwd", async () => {
  const t = parent({ address: "vps/t5", title: "\u0001", foreground: { pid: 77 },
    labels: { ...labels, "claude.effort": "none", "claude.perm": "bypassPermissions" } });
  const { calls, error } = await same("start", "vps/t5", [t, { address: "vps/t9", state: "live", name: "fork-t5-1", labels: {} }]);
  assert.equal(error, null);
  assert.ok(calls.at(-1).includes("--on") && calls.at(-1).includes("fork: t5") && calls.at(-1).includes("/start"));
});

test("fork start: refusals", async () => {
  for (const over of [{ status: { app: "claude-code", state: "working" } }, { foreground: { pid: 1, cwd: "/w" } },
    { labels: { ...labels, "claude.model": "" } }, { cwd: "", foreground: { pid: 77 } }, { state: "finished" }]) {
    const { calls, error } = await same("start", "t5", [parent(over)]);
    assert.ok(error);
    assert.ok(!calls.some((c) => c[0] === "run"));
  }
});

test("report and stop", async () => {
  const fork = (over = {}) => ({ address: "t6", state: "live", status: { state: "idle" }, labels: { "fork.parent": "t5" }, ...over });
  assert.deepEqual((await same("report", "t6", [fork()])).calls.at(-1).slice(0, 3), ["send", "t6", "--"]);
  assert.deepEqual((await same("stop", "t6", [fork()])).calls.map((c) => c[0]), ["get", "kill", "rm"]);
  assert.equal((await same("report", "t6", [fork({ status: { state: "working" } })])).error, "fork가 작업 중입니다.");
  assert.equal((await same("stop", "t6", [fork({ state: "finished" })])).error, "fork 터미널이 이미 종료되었습니다.");
});
