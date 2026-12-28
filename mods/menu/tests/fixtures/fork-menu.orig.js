import { div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, closeOverlay, hc, notify, openOverlay, props, readTextFile, terminals } from "herdr";

const MOD = "agents-fork";
const PERMISSIONS = new Set(["acceptEdits", "auto", "bypassPermissions", "manual", "default", "dontAsk", "plan"]);
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

export function agentContextMenu(row, address, app, labels) {
  const isFork = Boolean(labels?.["fork.parent"]);
  if (!isFork && app !== "claude-code") return row;
  return row.on_mouse_down("right", (event, cx) => {
    cx.stop_propagation();
    openOverlay({
      // 그림자 여백(8px)만큼 당겨서 메뉴 상자의 왼쪽 위 모서리가 마우스 위치에 오게 한다.
      mod: MOD, kind: "popup", frame: "none", at: { x: event.position.x - 8, y: event.position.y - 8 }, width: 192, height: isFork ? 96 : 84,
      props: { agentMenu: { address, isFork, app } },
    });
  });
}

function forkReason(terminal, status, app) {
  const labels = terminal?.labels;
  if (!terminal || terminal.state !== "live") return "종료된 터미널";
  if (labels?.["fork.parent"] || app !== "claude-code") return "Claude Code 세션에서만 가능";
  if (status === "working") return "작업 중";
  if (status === "blocked") return "사용자 입력 대기 중";
  if (status !== "idle" && status !== "done") return "Claude 상태 확인 중";
  if (!labels?.["claude.session"]) return "세션 정보 없음 · Claude 재시작 필요";
  if (!labels["claude.model"]) return "모델 확인 중 · 응답 후 사용 가능";
  if (!PERMISSIONS.has(labels["claude.perm"])) return "권한 확인 중 · 첫 응답 후 사용 가능";
  if (!/^[1-9]\d*$/.test(labels["claude.pid"] ?? "") || !labels["claude.started"]) return "Claude 프로세스 확인 불가";
  return null;
}

async function callHc(args) {
  const result = await hc(args);
  if (result.code !== 0) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || `hc ${args[0]} 실패`);
  }
  return result.stdout;
}

async function getTerminal(address) {
  return JSON.parse(await callHc(["get", address, "--json"]));
}

async function checkedParent(address) {
  const parent = await getTerminal(address);
  const reason = forkReason(parent, parent.status?.state, parent.status?.app);
  if (reason) throw new Error(reason);
  if (Number(parent.labels["claude.pid"]) !== parent.foreground?.pid) {
    throw new Error("기록된 Claude 프로세스가 현재 전경 프로세스와 다릅니다.");
  }
  if (!(parent.foreground.cwd || parent.cwd)) throw new Error("Claude 작업 폴더 확인 불가");
  return parent;
}

function nextName(address, listed) {
  const prefix = `fork-${address}-`;
  const names = listed.filter(t => t.name?.startsWith(prefix));
  const numbers = names.map(t => Number(t.name.slice(prefix.length))).filter(Number.isSafeInteger);
  return prefix + (Math.max(0, ...numbers) + 1);
}

async function forkAgent(address) {
  await checkedParent(address);
  const dir = `${appHome()}/mods/${MOD}`;
  const template = await readTextFile(`${dir}/first-message.md`);
  if (!template?.trim()) throw new Error("첫 메시지 파일이 비어 있거나 없습니다.");
  const slash = address.lastIndexOf("/");
  const machine = slash < 0 ? null : address.slice(0, slash);
  const local = address.slice(slash + 1);
  const listed = JSON.parse(await callHc(["ls", "--all", "--json"])).terminals;
  const name = nextName(local, listed.filter(t => machine ? t.address.startsWith(`${machine}/`) : !t.address.includes("/")));

  // Do no asynchronous preparation after the final core status check.
  const parent = await checkedParent(address);
  const labels = parent.labels;
  const title = (parent.title ?? "").replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
  const displayName = `fork: ${Array.from(title).slice(0, 64).join("") || local}`;
  const firstMessage = template.trimEnd().replace(/\{\{(PARENT|NAME)\}\}/g,
    (_match, key) => key === "PARENT" ? local : displayName);
  const effort = labels["claude.effort"];
  const perm = labels["claude.perm"] === "default" ? "manual" : labels["claude.perm"];
  const launcher = machine
    ? ["/bin/sh", "-c", 'exec "$HOME/.config/herdr-app/mods/agents-fork/bin/fork-launch.sh" "$@"', MOD]
    : [`${dir}/bin/fork-launch.sh`];
  await callHc([
    "run", "--bg", "--json", "--no-notify",
    "--parent", address, "--cwd", parent.foreground.cwd || parent.cwd,
    ...(machine ? ["--on", machine] : []),
    "--name", name, "--label", `fork.parent=${local}`, "--label", `fork.name=${displayName}`,
    "--", ...launcher, labels["claude.pid"], labels["claude.started"],
    "claude", "--resume", labels["claude.session"], "--fork-session", "-n", displayName,
    "--model", labels["claude.model"], ...(EFFORTS.has(effort) ? ["--effort", effort] : []),
    "--permission-mode", perm, "--", firstMessage,
  ]);
}

async function actOnFork(address, action) {
  const fork = await getTerminal(address);
  if (fork.state !== "live" || !fork.labels?.["fork.parent"]) throw new Error("fork 터미널이 이미 종료되었습니다.");
  if (action === "report") {
    if (fork.status?.state === "working") throw new Error("fork가 작업 중입니다.");
    await callHc(["send", address, "--", "지금까지의 결과를 요약해 메인에 보고하라. 사용자가 메인에 보고 메뉴로 명시적으로 요청했다."]);
  } else {
    await callHc(["kill", address]);
    await callHc(["rm", address]);
  }
}

export function renderAgentMenu(t, view) {
  const { agentMenu: { address, isFork, app: clickedApp }, overlay } = props();
  const terminal = terminals().find(item => item.address === address);
  const status = terminal?.status;
  const app = terminal?.report?.app ?? terminal?.agent ?? clickedApp;
  const reason = forkReason(terminal, status, app);
  const liveFork = terminal?.state === "live" && Boolean(terminal.labels?.["fork.parent"]);
  function item(id, label, disabledReason, action) {
    const disabled = Boolean(disabledReason) || view.actionPending;
    return v_flex().id(id).px(8).h(26).rounded(8).justify_center()
      .text_color(disabled ? t.dim : t.foreground)
      .child(div().child(label))
      .when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_event, cx) => {
          if (view.actionPending) return;
          view.actionPending = true;
          cx.notify();
          cx.spawn(async cx => {
            try {
              await action();
              closeOverlay(overlay);
            } catch (error) {
              view.actionPending = false;
              notify({ title: label, body: String(error.message ?? error), level: "warning" });
              cx.notify();
            }
          });
        }));
  }

  // 팝업 창은 상자보다 사방 8px 크다: 상자 밖에 그려지는 그림자가 잘리지 않게 한다.
  return div().size_full().p(8).child(v_flex().size_full().p(4).gap(2).bg(t.popover).rounded(12).border_1().border_color(t.border).shadow_lg().text_size(13)
    .children(isFork ? [
      item("fork-report", "메인에 보고", !liveFork || status === "working", () => actOnFork(address, "report")),
      item("fork-stop", "종료", !liveFork, () => actOnFork(address, "stop")),
      ...(liveFork && status === "working" ? [div().px(8).text_size(11).text_color(t.dim).child("fork가 작업 중입니다")] : []),
    ] : [
      item("fork-start", "fork", reason, () => forkAgent(address)),
      ...(reason ? [div().px(8).text_size(11).text_color(t.dim).child(reason)] : []),
    ]));
}
