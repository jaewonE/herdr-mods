// herdr-menu의 순수 로직: manifest 검증, 조건 평가, 치환. 호스트 API를 쓰지 않는다(Node에서 시험한다).

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStrings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");

const CONDITION_KEYS = ["agent", "state", "status", "local", "label", "not"];
const LABEL_KEYS = ["present", "in", "match"];

// 조건 하나의 잘못된 점, 없으면 null. `reason`은 enable 규칙에서만 쓴다.
function conditionError(c) {
  if (!isObject(c)) return "조건은 객체여야 합니다";
  const keys = Object.keys(c).filter((k) => k !== "reason");
  const unknown = keys.find((k) => !CONDITION_KEYS.includes(k) && !LABEL_KEYS.includes(k));
  if (unknown) return `모르는 조건 '${unknown}'`;
  if (!keys.some((k) => CONDITION_KEYS.includes(k))) return "빈 조건";
  if ("agent" in c && !isStrings(c.agent)) return "agent는 문자열 배열";
  if ("state" in c && typeof c.state !== "string") return "state는 문자열";
  if ("status" in c && !isStrings(c.status)) return "status는 문자열 배열";
  if ("local" in c && typeof c.local !== "boolean") return "local은 true/false";
  const modifiers = LABEL_KEYS.filter((k) => k in c);
  if ("label" in c) {
    if (typeof c.label !== "string" || !c.label) return "label은 키 이름";
    if (!modifiers.length) return "label에는 present, in, match 중 하나가 필요합니다";
    if ("present" in c && typeof c.present !== "boolean") return "present는 true/false";
    if ("in" in c && !isStrings(c.in)) return "in은 문자열 배열";
    if ("match" in c) {
      try { new RegExp(c.match); } catch { return "match가 올바른 정규식이 아닙니다"; }
    }
  } else if (modifiers.length) return `${modifiers[0]}는 label과 함께 씁니다`;
  if ("not" in c) return conditionError(c.not);
  return null;
}

function itemError(item) {
  if (!isObject(item)) return "항목은 객체여야 합니다";
  for (const key of ["id", "context", "label"]) {
    if (typeof item[key] !== "string" || !item[key]) return `${key}가 없습니다`;
  }
  if ("order" in item && !Number.isFinite(item.order)) return "order는 숫자";
  for (const key of ["when", "enable"]) {
    if (!(key in item)) continue;
    if (!Array.isArray(item[key])) return `${key}는 배열`;
    for (const c of item[key]) {
      const error = conditionError(c);
      if (error) return `${key}: ${error}`;
    }
  }
  for (const key of ["checked", "detail"]) {
    if (!(key in item)) continue;
    if (!isObject(item[key]) || typeof item[key].label !== "string") return `${key}.label이 필요합니다`;
  }
  const argv = item.action?.exec;
  if (!isStrings(argv) || !argv.length) return "action.exec는 비어 있지 않은 문자열 배열";
  return null;
}

// manifest 한 파일을 읽는다. 잘못된 파일·항목은 버리고 errors에 사유를 남긴다.
export function parseManifest(text, mod) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { items: [], errors: [`${mod}/menu.json: JSON 오류: ${error.message}`] };
  }
  if (!isObject(data) || data.version !== 1 || !Array.isArray(data.items)) {
    return { items: [], errors: [`${mod}/menu.json: version 1과 items 배열이 필요합니다`] };
  }
  const items = [];
  const errors = [];
  for (const [index, item] of data.items.entries()) {
    const error = itemError(item);
    if (error) errors.push(`${mod}/menu.json: items[${index}]: ${error}`);
    else items.push({ ...item, mod });
  }
  return { items, errors };
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function sortItems(items) {
  return [...items].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || compare(a.mod, b.mod) || compare(a.id, b.id));
}

// terminals()의 항목에서 에이전트 종류. 에이전트 보고가 있으면 그것이 우선이다.
export const agentOf = (terminal) => terminal?.report?.app ?? terminal?.agent ?? "";

export const machineOf = (address) => (address.includes("/") ? address.slice(0, address.indexOf("/")) : "");

const labelOf = (terminal, key) => {
  const value = terminal?.labels?.[key];
  return value === undefined || value === null ? "" : String(value);
};

// 조건의 모든 키가 참이어야 참이다. ctx: { address, terminal }
export function matches(c, ctx) {
  const { address, terminal } = ctx;
  if ("agent" in c && !c.agent.includes(agentOf(terminal))) return false;
  if ("state" in c && terminal?.state !== c.state) return false;
  if ("status" in c && !c.status.includes(terminal?.status)) return false;
  if ("local" in c && !machineOf(address) !== c.local) return false;
  if ("label" in c) {
    const value = labelOf(terminal, c.label);
    if ("present" in c && Boolean(value) !== c.present) return false;
    if ("in" in c && !c.in.includes(value)) return false;
    if ("match" in c && !(value && new RegExp(c.match).test(value))) return false;
  }
  if ("not" in c && matches(c.not, ctx)) return false;
  return true;
}

// 메뉴에 그릴 줄. enable은 처음 실패한 규칙의 reason을 보인다.
export function resolveItems(items, context, ctx) {
  return sortItems(items)
    .filter((item) => item.context === context && (item.when ?? []).every((c) => matches(c, ctx)))
    .map((item) => {
      const failed = (item.enable ?? []).find((c) => !matches(c, ctx));
      return {
        item,
        disabled: Boolean(failed),
        reason: failed?.reason ?? "",
        checked: Boolean(item.checked) && matches({ present: true, ...item.checked }, ctx),
        detail: item.detail ? labelOf(ctx.terminal, item.detail.label) : "",
      };
    });
}

export function commandFor(item, vars) {
  return item.action.exec.map((arg) => arg.replace(/\{(address|agent|mod|machine)\}/g, (_match, key) => vars[key] ?? ""));
}

const jsonObject = (text) => {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};

// action 실행 결과를 { ok, message } 로 바꾼다. message는 토스트 본문이다.
export function parseResult({ code, stdout, stderr }) {
  const out = jsonObject(stdout.trim());
  if (code === 0) return { ok: true, message: typeof out?.message === "string" ? out.message : "" };
  const error = out?.error ?? jsonObject(stderr.trim())?.error;
  return { ok: false, message: (typeof error === "string" && error) || stderr.trim() || stdout.trim() || `종료 코드 ${code}` };
}
