/**
 * What changed in a model since a language server was asked about it, and
 * whether edits it answered still mean the places it meant. For the answers
 * that are used after more has been typed (a completion item's additional
 * edits); one used at once names the version it was made for instead
 * (`FileTextEdit.version`, `workspaceEdit.ts` `madeFor`).
 */

import {
  comparePos,
  rangeEnd,
  rangeStart,
  type Range,
  type TextEdit,
} from "../core/types";

/** What is read of a Monaco model. */
export interface ChangingText {
  onDidChangeContent(
    listener: (event: {
      readonly changes: readonly {
        readonly range: Range;
        readonly text: string;
      }[];
    }) => void,
  ): { dispose(): void };
}

interface Change {
  readonly range: Range;
  /** Every line below it is the line it was. */
  readonly withinLine: boolean;
}

export class ChangesSince {
  readonly #model: ChangingText;
  readonly #changes: Change[];
  readonly #listening: { dispose(): void };

  /** Follows `model` from now on, until it is disposed. */
  constructor(model: ChangingText, before: readonly Change[] = []) {
    this.#model = model;
    this.#changes = [...before];
    this.#listening = model.onDidChangeContent(({ changes }) => {
      for (const { range, text } of changes)
        this.#changes.push({
          range,
          withinLine:
            range.startLineNumber === range.endLineNumber &&
            !/[\r\n]/u.test(text),
        });
    });
  }

  /** Another that began where this one did and goes on after this one is disposed. */
  fork(): ChangesSince {
    return new ChangesSince(this.#model, this.#changes);
  }

  /**
   * Whether `edits`, made for the text as it was at first, would now go
   * elsewhere: a change since is over the text of one, or before it and
   * shifting it. `shifted`: the line whose own shift the caller makes good.
   */
  displace(edits: readonly TextEdit[], shifted?: number): boolean {
    return this.#changes.some(({ range, withinLine }) =>
      edits.some((edit) => {
        const start = rangeStart(edit.range);
        // It is after the edit: what stands before it stays.
        if (comparePos(rangeStart(range), rangeEnd(edit.range)) >= 0)
          return false;
        if (comparePos(rangeEnd(range), start) > 0 || !withinLine) return true;
        return (
          start.lineNumber === range.endLineNumber &&
          start.lineNumber !== shifted
        );
      }),
    );
  }

  dispose(): void {
    this.#listening.dispose();
  }
}
