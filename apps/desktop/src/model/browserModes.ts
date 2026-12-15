/**
 * What a Workspace's Agents may do with its browser (`[browser] mode`,
 * `docs/browser.md`, "On and off"), in the order they are offered, with
 * what each one does: the one list the status bar's choices, the phone's
 * Browser panel and the Agents' refusal say them from — as the
 * Orchestrator's `MODES` are its.
 */

import type { BrowserMode } from "./config.js";

export const BROWSER_MODES: readonly {
  readonly mode: BrowserMode;
  readonly label: string;
  readonly hint: string;
}[] = [
  {
    mode: "full",
    label: "Full",
    hint: "Full Session（保持しているサインイン）を含む、すべてのタブを使える。",
  },
  {
    mode: "secret",
    label: "Secret Only",
    hint: "Secret container のタブだけを使える。Full Session には届かない。",
  },
  {
    mode: "off",
    label: "Off",
    hint: "何もできない。実行中の操作もすぐ止まる（タブはそのまま）。",
  },
];

/** A mode's label: `Secret Only`. */
export function browserModeLabel(mode: BrowserMode): string {
  const found = BROWSER_MODES.find((one) => one.mode === mode);
  if (found === undefined) throw new Error(`no browser mode ${mode}`);
  return found.label;
}
