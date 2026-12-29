/**
 * A change to one of the person's settings files that waits for their
 * answer, and the words that ask (`docs/decisions/settings-reload.md`): the
 * one question for every such file, on main's notice board and in the
 * Settings window. The diff itself is `settingsDiff.ts`.
 *
 * Pure, and a page's to import.
 */

import { othersWords } from "./cutText.js";
import type { Wording } from "./notice.js";
import { baseName } from "./pathNames.js";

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
 * The change to one file that waits for the person, with what was read of
 * it (`Read`), until they answer or the file is put back. It is said once
 * per revision, and that nothing waits any more, if something did.
 */
export class WaitingChange<Read> {
  #waiting: { readonly change: PendingChange; readonly read: Read } | undefined;

  constructor(
    private readonly said: (change: PendingChange | undefined) => void,
  ) {}

  get change(): PendingChange | undefined {
    return this.#waiting?.change;
  }

  /** `change` waits from now on, in place of any other. */
  ask(change: PendingChange, read: Read): void {
    if (this.change?.revision === change.revision) return;
    this.#waiting = { change, read };
    this.said(change);
  }

  /** Nothing waits any more. */
  withdraw(): void {
    if (this.#waiting === undefined) return;
    this.#waiting = undefined;
    this.said(undefined);
  }

  /**
   * The person said to take the change they were shown, of `revision`: it is
   * given to `take`. `false`: what waits is not that one, and nothing is
   * taken by an answer to something else.
   */
  accept(revision: string, take: (read: Read) => void): boolean {
    if (this.#waiting?.change.revision !== revision) return false;
    take(this.#waiting.read);
    this.withdraw();
    return true;
  }
}

/** The refusal of a write of DevHub's own while a change made to `file` outside DevHub is not applied: with what to do. */
export function changedOutsideWords(file: string): string {
  return `${baseName(file)} が DevHub の外で変更されていて、その変更がまだ適用されていないため、書き込みませんでした。通知の「${RELOAD_LABEL}」でその変更を適用するか、ファイルを元に戻してから、もう一度行ってください。`;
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
    summary: `${name} が DevHub の外で変更されました。${RELOAD_LABEL}しますか?`,
    detail: [
      ...lines,
      ...(cut
        ? [
            `${othersWords(diff.length - lines.length, "行")}。「${SHOW_ALL_LABEL}」ですべて確かめてから${RELOAD_LABEL}できます。`,
          ]
        : []),
      `「${RELOAD_LABEL}」を押すまで、DevHub はこれまでの内容で動作します。`,
    ].join("\n"),
  };
}
