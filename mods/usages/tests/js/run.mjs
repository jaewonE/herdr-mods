// Scenario tests for src/usages/main.js and ping-panel.js. Exit code 0 = all passed.
import assert from "node:assert/strict";
import { state } from "./stubs/herdr.mjs";
import { byId } from "./stubs/el.mjs";
const { default: Usages } = await import("../../src/usages/main.js");
const panel = await import("../../src/usages/ping-panel.js");

const tick = () => new Promise((r) => setTimeout(r, 0));
function fresh(sharedInit = {}) {
  state.shared = structuredClone(sharedInit);
  state.calls = [];
  byId.clear();
  const cx = { notify() {}, spawn(fn) { fn(cx); }, timer: { every() {} } };
  const v = new Usages();
  v.init({}, cx);
  return { v, cx };
}
const findCall = (...args) => state.calls.find((c) => JSON.stringify(c.args) === JSON.stringify(args));
const pingEnabled = (v) => { byId.clear(); v.render(); return Boolean(byId.get("ping").clicks); };
const modelErr = (model) => ({ status: "failed", error_kind: "model", error: "모델 없음", model, effort: "low",
  source: "user", candidates: [{ id: "haiku", label: "Haiku", effort: "low" }], candidates_error: null });

const tests = {
  // High 2: no full Ping while a model is being saved or re-pinged.
  async full_ping_blocked_during_save() {
    const { v, cx } = fresh();
    v.choose("claude", { id: "haiku", effort: "low" }, cx);
    assert.ok(findCall("set-ping-model", "claude", "haiku", "--effort", "low"));
    assert.equal(pingEnabled(v), false);
    v.ping(cx);
    assert.equal(findCall("ping"), undefined);
    findCall("set-ping-model", "claude", "haiku", "--effort", "low").resolve({ ok: true });
    await tick();
    assert.ok(v.pingBusy.has("claude") && !v.selecting.has("claude"));
    assert.equal(pingEnabled(v), false);
    v.ping(cx);
    assert.equal(findCall("ping"), undefined);
    findCall("ping", "claude").resolve({ claude: { status: "success", model: "haiku", effort: "low", source: "user" } });
    await tick();
    assert.equal(pingEnabled(v), true);
    v.ping(cx);
    assert.ok(findCall("ping"));
  },
  // Medium 4: reopening the popup with a shared editing list loads candidates.
  async init_loads_editing_candidates() {
    fresh({ "usages.pingPanel": { dismissed: [], editing: ["claude", "agy"] } });
    assert.ok(findCall("ping-models", "claude"));
    assert.ok(findCall("ping-models", "agy"));
    assert.equal(findCall("ping-models", "codex"), undefined);
  },
  // Medium 3: editing wins over a model-error block, and a failed list still keeps current/[기본값].
  async editing_over_failure_keeps_reset() {
    const { v } = fresh({ "usages.ping": { at: 1, results: { codex: modelErr("gpt-custom") } },
      "usages.pingPanel": { dismissed: [], editing: ["codex"] } });
    findCall("ping-models", "codex").resolve({ ok: false, error: "모델 목록 없음", provider: "codex",
      current: { model: "gpt-custom", effort: "low", source: "user" }, candidates: [] });
    await tick();
    const b = v.blockData("codex", state.shared["usages.ping"].results, state.shared["usages.pingPanel"]);
    assert.equal(b.failure, false);
    assert.equal(b.canReset, true);
    assert.equal(b.chips, 1);
    assert.equal(b.candidatesError, "모델 목록 없음");
  },
  // Medium 5a: × during a single Ping keeps the block folded when a model error comes back.
  async close_during_single_ping_stays_closed() {
    const { v, cx } = fresh({ "usages.ping": { at: 1, results: { claude: modelErr("claude-nope") } },
      "usages.pingPanel": { dismissed: [], editing: [] } });
    v.choose("claude", { id: "haiku", effort: "low" }, cx);
    findCall("set-ping-model", "claude", "haiku", "--effort", "low").resolve({ ok: true });
    await tick();
    v.dismiss("claude", cx);
    findCall("ping", "claude").resolve({ claude: modelErr("haiku") });
    await tick();
    assert.deepEqual(state.shared["usages.pingPanel"].dismissed, ["claude"]);
    assert.deepEqual(panel.openProviders(state.shared["usages.ping"].results, state.shared["usages.pingPanel"]), []);
    // Without ×, a model error keeps the block open.
    v.choose("claude", { id: "sonnet", effort: "low" }, cx);
    findCall("set-ping-model", "claude", "sonnet", "--effort", "low").resolve({ ok: true });
    await tick();
    state.calls.filter((c) => c.args[0] === "ping" && c.args[1] === "claude").at(-1).resolve({ claude: modelErr("sonnet") });
    await tick();
    assert.deepEqual(state.shared["usages.pingPanel"].dismissed, []);
  },
  // Medium 5b: a failed full Ping does not reopen the previous run's model-error block.
  async failed_full_ping_keeps_old_block_folded() {
    const { v, cx } = fresh({ "usages.ping": { at: 1, results: { claude: modelErr("claude-nope") } },
      "usages.pingPanel": { dismissed: ["claude"], editing: [] } });
    v.ping(cx);
    findCall("ping").reject(new Error("exec failed"));
    await tick();
    assert.ok(v.pingFailed.has("claude"));
    assert.deepEqual(state.shared["usages.pingPanel"].dismissed, ["claude"]);
    // Partial answer: claude missing, so its old open block folds; codex answered and is fresh.
    state.shared["usages.pingPanel"] = { dismissed: [], editing: [] };
    v.ping(cx);
    state.calls.filter((c) => c.args.length === 1 && c.args[0] === "ping").at(-1)
      .resolve({ codex: { status: "success" }, agy: modelErr("gemini-x") });
    await tick();
    assert.deepEqual(state.shared["usages.pingPanel"].dismissed, ["claude"]);
    assert.deepEqual(panel.openProviders(state.shared["usages.ping"].results, state.shared["usages.pingPanel"]), ["agy"]);
  },
  // Low 1: the error row adds LINE_GAP + ERR_H.
  async error_row_height() {
    assert.equal(panel.blockHeight({ chips: 3, error: true }), 90);
    assert.equal(panel.blockHeight({ chips: 3, error: false }), 66);
  },
  // Header Ping status stays hidden on fresh open until Ping (or single re-ping) is triggered.
  async ping_status_hidden_until_ping_clicked() {
    const { v, cx } = fresh({
      "usages.ping": { at: 1, results: { claude: { status: "success", model: "haiku", effort: "low" }, codex: { status: "success", model: "gpt-6-luna", effort: "low" } } },
    });
    byId.clear();
    v.render();
    assert.equal(byId.get("ping-status-claude"), undefined);
    assert.equal(byId.get("ping-status-codex"), undefined);
    // Single-provider re-ping shows status only for that provider.
    v.choose("claude", { id: "haiku", effort: "low" }, cx);
    findCall("set-ping-model", "claude", "haiku", "--effort", "low").resolve({ ok: true });
    await tick();
    byId.clear();
    v.render();
    assert.ok(byId.get("ping-status-claude"));
    assert.equal(byId.get("ping-status-codex"), undefined);
    findCall("ping", "claude").resolve({ claude: { status: "success", model: "haiku", effort: "low", source: "user" } });
    await tick();
    byId.clear();
    v.render();
    assert.ok(byId.get("ping-status-claude"));
    assert.equal(byId.get("ping-status-codex"), undefined);
    // Full Ping clears previous header statuses while running, then shows answered providers.
    v.ping(cx);
    byId.clear();
    v.render();
    assert.equal(byId.get("ping-status-claude"), undefined);
    findCall("ping").resolve({ claude: { status: "success" }, codex: { status: "success" }, agy: { status: "success" } });
    await tick();
    byId.clear();
    v.render();
    assert.ok(byId.get("ping-status-claude"));
    assert.ok(byId.get("ping-status-codex"));
    assert.ok(byId.get("ping-status-agy"));
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log(`ok ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.stack}`); }
}
process.exit(failed ? 1 : 0);
