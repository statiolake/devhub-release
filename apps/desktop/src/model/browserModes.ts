/**
 * What a Workspace's Agents may do with its browser (`[browser] mode`,
 * `docs/browser.md`, "On and off"), in the order they are offered, with
 * what each one does: the one list the status bar's choices, the phone's
 * Browser panel and the Agents' refusal say them from — as the
 * Orchestrator's `MODES` are its.
 */

/**
 * What a Workspace's Agents may do with the built-in browser (`[browser]
 * mode`): `full` — use every tab, the full-session container (DevHub's
 * kept profile) included; `secret` — secret containers (1, 2, 3 …: each its
 * own in-memory profile) only, the full session out of reach; `off` —
 * nothing. It is about Agents only: the person opens any container whatever
 * it says. Offered in this order, the most an Agent may do first, as the
 * terminals' (`TERMINAL_ACCESSES`).
 */
export const BROWSER_MODE_IDS = ["full", "secret", "off"] as const;
export type BrowserMode = (typeof BROWSER_MODE_IDS)[number];

const WORDS: Readonly<
  Record<BrowserMode, { readonly label: string; readonly hint: string }>
> = {
  full: {
    label: "Full",
    hint: "Full Session（保持しているサインイン）を含む、すべてのタブを使える。",
  },
  secret: {
    label: "Secret Only",
    hint: "Secret container のタブだけを使える。Full Session には届かない。",
  },
  off: {
    label: "Off",
    hint: "何もできない。実行中の操作もすぐ止まる（タブはそのまま）。",
  },
};

/** In `BROWSER_MODE_IDS`' order: the most an Agent may do first. */
export const BROWSER_MODES: readonly {
  readonly mode: BrowserMode;
  readonly label: string;
  readonly hint: string;
}[] = BROWSER_MODE_IDS.map((mode) => ({ mode, ...WORDS[mode] }));

/** One of the list's entries. */
export function browserModeOf(
  mode: BrowserMode,
): (typeof BROWSER_MODES)[number] {
  const found = BROWSER_MODES.find((one) => one.mode === mode);
  if (found === undefined) throw new Error(`no browser mode ${mode}`);
  return found;
}

/** A mode's label: `Secret Only`. */
export function browserModeLabel(mode: BrowserMode): string {
  return browserModeOf(mode).label;
}
