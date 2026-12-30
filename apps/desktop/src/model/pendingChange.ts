/**
 * A change to one of the person's settings files that waits for their answer,
 * and the words that ask (`docs/decisions/settings-reload.md`): the one
 * question for every such file, on main's notice board and in the Settings
 * window.
 *
 * Pure, and a page's to import.
 */

import { othersWords } from "./cutText.js";
import type { Wording } from "./notice.js";
import { baseName } from "./pathNames.js";

/**
 * `revision` is that of the bytes the diff was made from: an answer is for
 * those alone. `lines`: the diff as it is shown.
 */
export interface PendingChange {
  readonly file: string;
  readonly revision: string;
  readonly lines: readonly string[];
}

/**
 * The change to one file that waits, with what was read of it (`Read`). It is
 * said once per revision, and that nothing waits any more, if something did.
 */
export class WaitingChange<Read> {
  #waiting: { readonly change: PendingChange; readonly read: Read } | undefined;

  constructor(
    private readonly said: (change: PendingChange | undefined) => void,
  ) {}

  get change(): PendingChange | undefined {
    return this.#waiting?.change;
  }

  /** `change` waits in place of any other. */
  ask(change: PendingChange, read: Read): void {
    if (this.change?.revision === change.revision) return;
    this.#waiting = { change, read };
    this.said(change);
  }

  withdraw(): void {
    if (this.#waiting === undefined) return;
    this.#waiting = undefined;
    this.said(undefined);
  }

  /**
   * `revision` is that of the change the person was shown. `false`: what waits
   * is not that one, and nothing is taken by an answer to something else.
   */
  accept(revision: string, take: (read: Read) => void): boolean {
    if (this.#waiting?.change.revision !== revision) return false;
    take(this.#waiting.read);
    this.withdraw();
    return true;
  }
}

/**
 * The refusal of a write of DevHub's own while a change made to `file` outside
 * DevHub is not applied.
 */
export function changedOutsideWords(file: string): string {
  return `${baseName(file)} が DevHub の外で変更されていて、その変更がまだ適用されていないため、書き込みませんでした。通知の「${RELOAD_LABEL}」でその変更を適用するか、ファイルを元に戻してから、もう一度行ってください。`;
}

/** How many a notice shows at first. */
export const PENDING_LINES_SHOWN = 12;

export const RELOAD_LABEL = "再読み込み";

/** Cut at its verb, which the sentence it is put in ends. */
export const AS_BEFORE_UNTIL_ANSWERED = `「${RELOAD_LABEL}」を押すまで、DevHub はこれまでの内容で動`;

export const KEEP_LABEL = "今の設定のまま";

/** It shows a long diff whole: the way to its `RELOAD_LABEL`. */
export const SHOW_ALL_LABEL = "差分をすべて表示";

/**
 * The answer that applies the file is offered only beside the whole diff: one
 * cut short would apply lines the person was not shown.
 */
export function pendingFits(diff: readonly string[]): boolean {
  return diff.length <= PENDING_LINES_SHOWN;
}

/** `whole`: the diff whole though it does not fit. */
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
      `${AS_BEFORE_UNTIL_ANSWERED}きます。`,
    ].join("\n"),
  };
}
