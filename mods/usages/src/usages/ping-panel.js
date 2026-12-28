// Pure helpers for the Ping model panel. No Herdr imports, so `node` can check them directly.

export const PING_PROVIDERS = ["claude", "codex", "agy"];
export const ERROR_TEXT = {
  model: "모델 없음", auth: "인증 오류", rate_limit: "한도 초과",
  network: "네트워크 오류", timeout: "시간 초과", other: "실패",
};

// Fixed sizes. Every block and chip sets these heights explicitly so the sum below matches the render.
export const CONTENT_W = 400 - 28;
export const CHIP_W = 116; // 3 * 116 + 2 * 6 = 360 < CONTENT_W: 372 exactly wrapped to 2 per row in Herdr
export const CHIP_H = 24;
export const CHIP_GAP = 6;
export const CHIPS_PER_ROW = 3;
export const HEAD_H = 18;
export const NOTE_H = 16;
export const LINE_GAP = 4;
export const MSG_H = 16; // "후보 없음 …" line
export const LOADING_H = 24;
export const ERR_H = 20;
export const BLOCK_GAP = 8;
export const PANEL_PT = 8;
export const PANEL_BORDER = 1;
export const PANEL_MAX = 180; // PLAN said 220; Herdr clamps a popup to the window and cut ~19px at zoom 1.4
export const ROOT_GAP = 10;

export function pingLabel(r) {
  if (!r) return null;
  if (r.status === "success") return "성공";
  if (r.status === "missing") return "미설치";
  return r.error || ERROR_TEXT[r.error_kind] || "실패";
}

export function isModelError(r) {
  return r?.status === "failed" && r.error_kind === "model";
}

// Providers whose block is shown, in PING_PROVIDERS order.
export function openProviders(results, panel) {
  const dismissed = panel?.dismissed ?? [];
  const editing = panel?.editing ?? [];
  return PING_PROVIDERS.filter((p) =>
    (isModelError(results?.[p]) && !dismissed.includes(p)) || editing.includes(p));
}

export function mergePing(prev, results, at) {
  return { at, results: { ...(prev?.results ?? {}), ...(results ?? {}) } };
}

export function gridHeight(chips) {
  const rows = Math.max(1, Math.ceil(chips / CHIPS_PER_ROW));
  return rows * CHIP_H + (rows - 1) * CHIP_GAP;
}

// b: { chips: number, loading?: boolean, error?: boolean }. Zero chips shows the one-line message.
export function blockHeight(b) {
  const body = b.loading ? LOADING_H : b.chips > 0 ? gridHeight(b.chips) : MSG_H;
  // The error row is one more flex child, so it adds the column gap as well as its own height.
  return HEAD_H + LINE_GAP + NOTE_H + LINE_GAP + body + (b.error ? LINE_GAP + ERR_H : 0);
}

export function panelHeight(blocks) {
  if (!blocks.length) return 0;
  const sum = blocks.reduce((n, b) => n + blockHeight(b), 0);
  return Math.min(PANEL_PT + PANEL_BORDER + sum + BLOCK_GAP * (blocks.length - 1), PANEL_MAX);
}

// Popup height for a base layout height plus the panel (and the root gap before it).
export function desiredHeight(base, blocks) {
  return base + (blocks.length ? ROOT_GAP + panelHeight(blocks) : 0);
}
