/**
 * `rename`: rename the symbol at the primary cursor (`docs/language-servers.md`
 * "Features, keys and how each is drawn").
 *
 * With `prepareRename` the server says whether the position can be renamed
 * (no is `<server>: ここでは名前を変更できません`) and the name it starts from;
 * without it the word under the cursor is the start. The person types the
 * new name in DevHub's quick pick; an empty name, an unchanged one or a
 * cancel does nothing. The server's edit goes to the edit applier, in the
 * command's undo step (`ctx.edits`). A server's error is the command's.
 */

import { uncoded } from "../../../model/vimErrors";
import { primaryOf } from "../types";
import { nameAt } from "../../../model/nameAt";
import type { ChangeContext } from "../context";
import { serves, FEATURE_WORDS } from "../languageFeatures";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";
import type { Pos } from "../types";

function askName(ctx: ChangeContext, pos: Pos, placeholder: string): void {
  const typing = ctx.prompts.input({
    title: FEATURE_WORDS.rename,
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
          if (error !== undefined) done.error(uncoded(error));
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
    if (!serves(ctx, "rename")) return;
    const pos = primaryOf(ctx.cursors).head;
    if (!ctx.features.provides("prepareRename")) {
      const word = nameAt(
        ctx.buffer.getLineContent(pos.lineNumber),
        pos.column - 1,
      );
      if (word === undefined) {
        ctx.error(uncoded("カーソル位置に名前を変更する単語がありません"));
        return;
      }
      askName(ctx, pos, word.text);
      return;
    }
    const preparing = ctx.features.request("prepareRename", { pos });
    ctx.awaitResult(
      preparing,
      (after, prepared) => {
        if (prepared === null) {
          after.error(
            uncoded(`${preparing.server}: ここでは名前を変更できません`),
          );
          return;
        }
        askName(after, pos, prepared.placeholder);
      },
      { deadlineMs: DEADLINE_MS.short },
    );
  },
});
