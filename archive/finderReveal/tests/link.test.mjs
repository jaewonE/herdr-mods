// handleLink 분기 확인. "herdr" import를 목 모듈로 바꿔 node에서 실행한다.
// 실행: node tests/link.test.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const src = readFileSync(new URL("../mod/finder-reveal/link.js", import.meta.url), "utf8");
const mock = "data:text/javascript," + encodeURIComponent("export const exec = (...a) => globalThis.__exec(...a);");
const patched = src.replace(/from\s+"herdr"/, `from ${JSON.stringify(mock)}`);
const { handleLink } = await import("data:text/javascript," + encodeURIComponent(patched));

// fs: { path: "dir" | "file" }; calls 기록
function setup(fs, { openCode = 0, reject = false } = {}) {
  const calls = [];
  globalThis.__exec = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (reject) throw new Error("cannot start");
    if (cmd === "test") {
      const [flag, p] = args;
      const kind = fs[p];
      const ok = flag === "-e" ? !!kind : flag === "-d" ? kind === "dir" : false;
      return { code: ok ? 0 : 1, stdout: "", stderr: "" };
    }
    if (cmd === "open") return { code: openCode, stdout: "", stderr: "" };
    throw new Error("unexpected " + cmd);
  };
  return calls;
}
const local = { terminal: "t", machine: null, cwd: "/", pane: null, tab: null, space: null };
const file = (path, src = local) => ({ link: { kind: "file", raw: String(path), path }, source: src });
const url = (u) => ({ link: { kind: "url", raw: u, url: u }, source: local });
const opens = (calls) => calls.filter((c) => c[0] === "open");

let c;
c = setup({ "/a/f.txt": "file" });
assert.equal(await handleLink(file("/a/f.txt")), "handled");
assert.deepEqual(opens(c), [["open", "-R", "/a/f.txt"]]);

c = setup({ "/a": "dir" });
assert.equal(await handleLink(file("/a")), "handled");
assert.deepEqual(opens(c), [["open", "/a"]]);

c = setup({});
assert.equal(await handleLink(file("/missing")), "pass");
assert.deepEqual(opens(c), []);

c = setup({ "/a/f.txt": "file" });
assert.equal(await handleLink(file(null)), "pass");
assert.equal(await handleLink(file("/a/f.txt", { ...local, machine: "remote1" })), "pass");
assert.deepEqual(c, []);

c = setup({ "/a/f.txt": "file" }, { openCode: 1 });
assert.equal(await handleLink(file("/a/f.txt")), "pass");

c = setup({ "/a/f.txt": "file" }, { reject: true });
assert.equal(await handleLink(file("/a/f.txt")), "pass");

c = setup({});
assert.equal(await handleLink(url("https://example.com/x")), "handled");
assert.equal(await handleLink(url("HTTP://example.com")), "handled");
assert.deepEqual(opens(c), [["open", "https://example.com/x"], ["open", "HTTP://example.com"]]);

c = setup({});
assert.equal(await handleLink(url("ftp://example.com")), "pass");
assert.equal(await handleLink(url("mailto:a@b.c")), "pass");
assert.deepEqual(c, []);

c = setup({}, { openCode: 1 });
assert.equal(await handleLink(url("https://example.com")), "pass");

console.log("ok: all handleLink branch tests passed");
