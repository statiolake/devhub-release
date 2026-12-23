import type { Mode } from "./types";

/**
 * What a mode is called where the person reads it: an Editor window's status
 * line, and a terminal's scrollback mode for the modes the two share
 * (`shell/terminal/control/scrollMode.ts`).
 */
export const MODE_NAMES: Readonly<Record<Mode, string>> = {
  normal: "ノーマル",
  insert: "挿入",
  replace: "置換",
  visual: "ビジュアル",
  visualLine: "ビジュアル 行",
  visualBlock: "ビジュアル 矩形",
};
