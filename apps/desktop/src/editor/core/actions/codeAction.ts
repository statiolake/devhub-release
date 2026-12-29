/**
 * `codeAction`, in normal and visual mode: the code actions at the cursor or the
 * selection (`docs/language-servers.md` "Features, keys and how each is
 * drawn").
 *
 * Normal mode asks at the cursor; visual mode at the selection (every
 * character of it, a line mode whole lines) and returns to normal mode.
 * The actions are listed in DevHub's quick pick (the preferred ones first,
 * the kind beside each, a disabled one listed with its reason and not
 * choosable); none is the message 「コードアクションはありません」. A choice
 * with an edit gives it to the edit applier in the command's undo step; a
 * choice with a command runs it in the server that offered it
 * (`workspace/executeCommand`; an edit and a command run the edit first).
 * The command's own edits arrive as the server's `workspace/applyEdit`, on
 * the page's path, not in this command's undo step, and the buffer
 * changing during that wait does not fail the command (`ignoreChanges`).
 */

import { uncoded } from "../../../model/vimErrors";
import type { PickRow } from "../../../model/pickRow";
import { primaryOf, range } from "../types";
import type { ChangeContext, ExContext } from "../context";
import type { CodeAction } from "../../../model/languageRequests";
import { serves, FEATURE_WORDS } from "../languageFeatures";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";
import { asOneRange, primarySelection } from "../targets";
import type { Range } from "../types";

/**
 * The range to ask about: the cursor's position, or the selection. A server
 * is asked about one range, so a block is asked about from its first line's
 * part to its last one's.
 */
function rangeOf(ctx: ChangeContext): Range {
  const selection = primarySelection(ctx);
  if (selection !== undefined) return asOneRange(ctx.buffer, selection);
  const { head } = primaryOf(ctx.cursors);
  return range(head, head);
}

function rowOf(action: CodeAction): PickRow {
  return {
    label: action.title,
    ...(action.kind === undefined || action.kind === ""
      ? {}
      : { detail: action.kind }),
    ...(action.disabled === undefined ? {} : { unavailable: action.disabled }),
  };
}

/** Carry out the chosen action: its edit, then its command. */
function take(ctx: ExContext, action: CodeAction): void {
  if (action.edit !== undefined) {
    const error = ctx.edits.apply(action.edit, ctx);
    if (error !== undefined) {
      ctx.error(uncoded(error));
      return;
    }
  }
  const command = action.command;
  if (command === undefined) return;
  if (action.server === undefined) {
    ctx.error(
      uncoded(
        `アクション ${action.title} には実行するサーバーの指定がありません`,
      ),
    );
    return;
  }
  ctx.awaitResult(
    ctx.features.request("executeCommand", {
      server: action.server,
      command,
    }),
    () => undefined,
    { deadlineMs: DEADLINE_MS.long, ignoreChanges: true },
  );
}

export const codeAction = defineAction({
  id: "codeAction",
  title: "コードアクションを選ぶ",
  english: "Choose Code Action",
  keys: ["g."],
  modes: ["normal", "visual"],
  run(ctx) {
    if (!serves(ctx, "codeAction")) return;
    const range = rangeOf(ctx);
    if (ctx.mode !== "normal") ctx.enterMode("normal");
    const asking = ctx.features.request("codeAction", { range });
    ctx.awaitResult(
      asking,
      (after, answered) => {
        if (answered.length === 0) {
          after.error(uncoded("コードアクションはありません"));
          return;
        }
        // Stable: the preferred ones first.
        const actions = [
          ...answered.filter((one) => one.preferred === true),
          ...answered.filter((one) => one.preferred !== true),
        ];
        const choosing = after.prompts.choose({
          title: FEATURE_WORDS.codeAction,
          question: FEATURE_WORDS.codeAction,
          rows: actions.map(rowOf),
        });
        after.awaitResult(
          choosing,
          (chosen, index) => {
            const action = index === undefined ? undefined : actions[index];
            if (action === undefined || action.disabled !== undefined) return;
            take(chosen, action);
          },
          { deadlineMs: "person" },
        );
      },
      { deadlineMs: DEADLINE_MS.long },
    );
  },
});
