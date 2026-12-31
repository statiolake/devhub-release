/** `.` and the insert log (`docs/editor.md` "Undo, change grouping and `.`"). */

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
  | { readonly kind: "key"; readonly key: Key; readonly typed?: string }
  | { readonly kind: "commit"; readonly text: string };

export interface ChangeRecord {
  readonly command: Command;
  readonly log?: readonly InsertLogItem[];
}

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
    if (item.kind === "commit") text += item.text;
    else if (item.typed !== undefined) text += item.typed;
    else if (item.key === "<CR>") text += "\n";
    else if (item.key === "<Tab>") text += "\t";
    else if (item.key === "<BS>")
      text = text.slice(0, previousGrapheme(text, text.length));
    else if (isPlainChar(item.key)) text += item.key;
  }
  return text;
}
