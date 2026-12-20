/**
 * `grn`: rename the symbol at the primary cursor (`docs/editor-extensions.md`
 * "Features, keys and how each is drawn").
 *
 * With `prepareRename` the server says whether the position can be renamed
 * (no is `E: <server>: cannot rename here`) and the name it starts from;
 * without it the word under the cursor is the start. The person types the
 * new name in DevHub's quick pick; an empty name, an unchanged one or a
 * cancel does nothing. The server's edit goes to the edit applier, in the
 * command's undo step (`ctx.edits`). A server's error is the command's.
 */

import type { ChangeContext } from "../context";
import { noLanguageServer } from "../languageFeatures";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";
import type { Pos } from "../types";

/** The word (letters, digits, `_`) the position is in or at the start of. */
function wordAt(line: string, column: number): string | undefined {
  const word = /[\p{L}\p{N}_]/u;
  const chars = [...line];
  // `column` is UTF-16; walk to the index of the character at it.
  let index = 0;
  let unit = 0;
  while (index < chars.length && unit + chars[index].length <= column - 1) {
    unit += chars[index].length;
    index++;
  }
  if (index >= chars.length || !word.test(chars[index])) return undefined;
  let start = index;
  let end = index;
  while (start > 0 && word.test(chars[start - 1])) start--;
  while (end < chars.length && word.test(chars[end])) end++;
  return chars.slice(start, end).join("");
}

function askName(ctx: ChangeContext, pos: Pos, placeholder: string): void {
  const typing = ctx.prompts.input({
    title: "名前の変更",
    question: `${placeholder} の新しい名前`,
    default: placeholder,
  });
  ctx.awaitResult(
    typing,
    (after, typed) => {
      const name = typed?.trim();
      if (name === undefined || name === "" || name === placeholder) return;
      const renaming = after.features.request("rename", {
        pos,
        newName: name,
      });
      after.awaitResult(
        renaming,
        (done, edit) => {
          const error = done.edits.apply(edit, done);
          if (error !== undefined) done.error(error);
        },
        { deadlineMs: DEADLINE_MS.long },
      );
    },
    { deadlineMs: "person" },
  );
}

export const rename = defineAction({
  id: "rename",
  title: "シンボルの名前を変更",
  english: "Rename Symbol",
  keys: ["gR"],
  run(ctx) {
    if (!ctx.features.provides("rename")) {
      ctx.error(noLanguageServer(ctx.language.id, "rename"));
      return;
    }
    const pos = ctx.cursors.cursors[ctx.cursors.primary].head;
    if (!ctx.features.provides("prepareRename")) {
      const word = wordAt(
        ctx.buffer.getLineContent(pos.lineNumber),
        pos.column,
      );
      if (word === undefined) {
        ctx.error("E: カーソル位置に名前を変更する単語がありません");
        return;
      }
      askName(ctx, pos, word);
      return;
    }
    const preparing = ctx.features.request("prepareRename", { pos });
    ctx.awaitResult(
      preparing,
      (after, prepared) => {
        if (prepared === null) {
          after.error(`E: ${preparing.server}: ここでは名前を変更できません`);
          return;
        }
        askName(after, pos, prepared.placeholder);
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});
