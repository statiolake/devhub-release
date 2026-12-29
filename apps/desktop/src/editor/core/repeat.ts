/**
 * `.` and the insert log (`docs/editor.md` "Undo, change grouping and `.`").
 *
 * The last change is the last repeatable `Command` (the resolved operator,
 * motion or text object, count, register and character arguments) and, if
 * it entered insert mode, the **insert log**: the keys typed in the insert
 * and each IME commit as text. `.` runs the command again at every current
 * cursor and replays the log through the same insert-mode entries
 * (`Engine.repeatLast`). A count before `.` replaces the command's count.
 */

import type { Command } from "./parser";
import type { Key } from "./types";
import { previousGrapheme } from "./text";
import { isPlainChar } from "../../model/vimKeys";

/**
 * One thing done in insert mode: a key, or the text an IME committed.
 * `typed` is the text a key put in that it does not say (`<C-r>a`): `".` has
 * it, and `.` does the key again.
 */
export type InsertLogItem =
  | { readonly key: Key; readonly typed?: string }
  | { readonly commit: string };

export interface ChangeRecord {
  readonly command: Command;
  /** What was typed, when the command entered insert mode. */
  readonly log?: readonly InsertLogItem[];
}

/** `command` with `count` in place of its own. */
export function withCount(command: Command, count: number): Command {
  return { ...command, count };
}

/**
 * The text an insert typed (`".`): its characters and commits, `<CR>` as a
 * line break, `<BS>` taking back what it typed last, and what a key put in
 * (`typed`: `<C-r>a`). Keys with other meanings (`<C-w>`) leave it as it is.
 */
export function insertedText(log: readonly InsertLogItem[]): string {
  let text = "";
  for (const item of log) {
    if ("commit" in item) text += item.commit;
    else if (item.typed !== undefined) text += item.typed;
    else if (item.key === "<CR>") text += "\n";
    else if (item.key === "<Tab>") text += "\t";
    else if (item.key === "<BS>")
      text = text.slice(0, previousGrapheme(text, text.length));
    else if (isPlainChar(item.key)) text += item.key;
  }
  return text;
}
