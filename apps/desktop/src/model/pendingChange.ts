/**
 * A change to one of the person's settings files that waits for their
 * answer, and the words that ask (`docs/decisions/settings-reload.md`): the
 * one question for every such file, on main's notice board and in the
 * Settings window. The diff itself is `settingsDiff.ts`.
 *
 * Pure, and a page's to import.
 */

import type { Wording } from "./notice.js";

/**
 * A change waiting for the person's answer: the file, the revision of the
 * bytes the diff was made from (an answer is for those bytes alone), and the
 * diff in lines, as it is shown.
 */
export interface PendingChange {
  readonly file: string;
  readonly revision: string;
  readonly lines: readonly string[];
}

/**
 * How many lines of a diff a notice shows at first. A longer diff is shown
 * whole before it can be accepted (`pendingFits`).
 */
export const PENDING_LINES_SHOWN = 12;

/** The label of the answer that applies the file. */
export const RELOAD_LABEL = "再読み込み";

/** The label of the answer that leaves DevHub on what it runs on. */
export const KEEP_LABEL = "今の設定のまま";

/** The label that shows a long diff whole: the way to its `RELOAD_LABEL`. */
export const SHOW_ALL_LABEL = "差分をすべて表示";

/**
 * Whether the question shows the whole of `diff` at first. The answer that
 * applies the file is offered only beside the whole diff: one cut short
 * would apply lines the person was not shown.
 */
export function pendingFits(diff: readonly string[]): boolean {
  return diff.length <= PENDING_LINES_SHOWN;
}

/**
 * The question, in the person's terms: the summary names the file and asks,
 * the detail is the diff and what DevHub does until it is answered. The
 * diff is whole when it fits or `whole` says so; else its first
 * `PENDING_LINES_SHOWN` lines, the rest counted, and how to see them.
 */
export function pendingWords(
  name: string,
  diff: readonly string[],
  whole = false,
): Wording {
  const cut = !whole && !pendingFits(diff);
  const lines = cut ? diff.slice(0, PENDING_LINES_SHOWN) : diff;
  return {
    summary: `${name} が DevHub の外で変更されました。再読み込みしますか?`,
    detail: [
      ...lines,
      ...(cut
        ? [
            `ほか ${String(diff.length - lines.length)} 行。「${SHOW_ALL_LABEL}」ですべて確かめてから再読み込みできます。`,
          ]
        : []),
      `「${RELOAD_LABEL}」を押すまで、DevHub はこれまでの内容で動作します。`,
    ].join("\n"),
  };
}
