// finder-reveal: Cmd+클릭한 링크를 macOS 쪽에서 연다.
// - http/https 웹 링크 → 기본 브라우저 (`open <url>`)
// - 로컬 폴더 → Finder 창 (`open <path>`)
// - 로컬 파일 → Finder에서 선택 (`open -R <path>`)
// 그 밖(다른 스킴, 원격 터미널, 해석 불가·없는 경로)은 "pass"로 Herdr 기본 동작에 맡긴다.
import { exec } from "herdr";

const WEB = /^https?:\/\//i;

async function run(command, args) {
  try {
    const r = await exec(command, args);
    return r.code === 0;
  } catch {
    return false; // 프로그램을 시작하지 못함
  }
}

/** @type {import("herdr").HandleLink} */
export async function handleLink(click) {
  const { link, source } = click;

  if (link.kind === "url") {
    if (!WEB.test(link.url)) return "pass";
    return (await run("open", [link.url])) ? "handled" : "pass";
  }

  if (link.kind !== "file" || !link.path || source?.machine) return "pass";

  const path = link.path;
  if (!(await run("test", ["-e", path]))) return "pass";

  const isDir = await run("test", ["-d", path]);
  const ok = await run("open", isDir ? [path] : ["-R", path]);
  return ok ? "handled" : "pass";
}
