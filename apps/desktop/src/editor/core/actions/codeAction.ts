/**
 * `gra`, in normal and visual mode: the code actions at the cursor or the
 * selection (`docs/editor-extensions.md` "Features, keys and how each is
 * drawn").
 *
 * Normal mode asks at the cursor; visual mode at the selection (every
 * character of it, a line mode whole lines) and returns to normal mode.
 * The actions are listed in DevHub's quick pick (the preferred ones first,
 * the kind beside each, a disabled one listed with its reason and not
 * choosable); none is the message `No code actions available`. A choice
 * with an edit gives it to the edit applier in the command's undo step; a
 * choice with a command runs it in the server that offered it
 * (`workspace/executeCommand`; an edit and a command run the edit first).
 * The command's own edits arrive as the server's `workspace/applyEdit`, on
 * the page's path, not in this command's undo step, and the buffer
 * changing during that wait does not fail the command (`ignoreChanges`).
 */

import type { ChangeContext, ExContext } from "../context";
import {
  noLanguageServer,
  type CodeAction,
  type PromptRow,
} from "../languageFeatures";
import { DEADLINE_MS } from "../pending";
import { defineAction } from "../registry";
import type { Range } from "../types";

/** The range to ask about: the cursor's position, or the selection. */
function rangeOf(ctx: ChangeContext): Range {
  const cursor = ctx.cursors.cursors[ctx.cursors.primary];
  const forward =
    cursor.anchor.lineNumber < cursor.head.lineNumber ||
    (cursor.anchor.lineNumber === cursor.head.lineNumber &&
      cursor.anchor.column <= cursor.head.column);
  const start = forward ? cursor.anchor : cursor.head;
  const end = forward ? cursor.head : cursor.anchor;
  if (ctx.mode === "visualLine") {
    return {
      startLineNumber: start.lineNumber,
      startColumn: 1,
      endLineNumber: end.lineNumber,
      endColumn: ctx.buffer.getLineMaxColumn(end.lineNumber),
    };
  }
  if (ctx.mode === "visual" || ctx.mode === "visualBlock") {
    // The selection covers the character under its end.
    const max = ctx.buffer.getLineMaxColumn(end.lineNumber);
    return {
      startLineNumber: start.lineNumber,
      startColumn: start.column,
      endLineNumber: end.lineNumber,
      endColumn: Math.min(max, end.column + 1),
    };
  }
  return {
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: start.lineNumber,
    endColumn: start.column,
  };
}

function rowOf(action: CodeAction): PromptRow {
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
      ctx.error(error);
      return;
    }
  }
  const command = action.command;
  if (command === undefined) return;
  if (action.server === undefined) {
    ctx.error(
      `E: アクション ${action.title} には実行するサーバーの指定がありません`,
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
    if (!ctx.features.provides("codeAction")) {
      ctx.error(noLanguageServer(ctx.language.id, "codeAction"));
      return;
    }
    const range = rangeOf(ctx);
    if (ctx.mode !== "normal") ctx.enterMode("normal");
    const asking = ctx.features.request("codeAction", { range });
    ctx.awaitResult(
      asking,
      (after, answered) => {
        if (answered.length === 0) {
          after.message("コードアクションはありません");
          return;
        }
        // Stable: the preferred ones first.
        const actions = [
          ...answered.filter((one) => one.preferred === true),
          ...answered.filter((one) => one.preferred !== true),
        ];
        const choosing = after.prompts.choose({
          title: "コードアクション",
          question: "コードアクション",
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
