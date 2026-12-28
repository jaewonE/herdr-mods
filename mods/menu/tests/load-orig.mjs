// 기존 fork-menu.js(fixtures)를 가짜 herdr 모듈로 불러온다.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

export async function loadOrig(appHome, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), "fork-orig-"));
  const source = readFileSync(fileURLToPath(new URL("./fixtures/fork-menu.orig.js", import.meta.url)), "utf8")
    .replace(/^import .*$/gm, "");
  globalThis.__host = {
    appHome: () => appHome,
    readTextFile: async (path) => readFileSync(path, "utf8"),
    hc: async (args) => {
      try {
        const stdout = execFileSync(env.hc, args, { env: { ...process.env, ...env.vars }, encoding: "utf8", stdio: "pipe" });
        return { code: 0, stdout, stderr: "" };
      } catch (error) {
        return { code: error.status, stdout: error.stdout, stderr: error.stderr };
      }
    },
  };
  const path = join(dir, "orig.mjs");
  writeFileSync(path, `const { appHome, readTextFile, hc } = globalThis.__host;\n${source}\nexport { forkReason, forkAgent, actOnFork };\n`);
  return import(pathToFileURL(path));
}
