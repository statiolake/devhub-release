/**
 * Case operators (`:help case`). Two entries share `~`: the action while
 * `editor.tilde_operator` is off, the operator while it is on; in visual mode
 * `~` is `g~` either way.
 */

import { rangeInLine } from "../../../model/rangeInLine";
import type { ChangeContext, OperatorTarget } from "../context";
import { tildeop } from "../options/tildeop";
import {
  type OperatorSpec,
  defineAction,
  defineAlias,
  defineOperator,
} from "../registry";
import {
  inCase,
  lowerOf,
  nextGrapheme,
  rot13,
  toggleCase,
  upperOf,
} from "../text";
import { roomAt } from "../cursors";
import { targetSpans } from "../targets";

function convertTargets(
  ctx: ChangeContext,
  targets: readonly OperatorTarget[],
  fn: (s: string) => string,
): void {
  for (const range of targetSpans(ctx, targets)) {
    if (range.startColumn >= range.endColumn) continue;
    const text = ctx.buffer.getValueInRange(range);
    const out = fn(text);
    if (out !== text) ctx.edit(range, out);
  }
  // Its column as it was: the edits replace the text it is in.
  for (const target of targets)
    ctx.placeCursor(target.cursor, () => target.start);
}

function caseOperator(
  id: string,
  keys: string[],
  fn: (s: string) => string,
  extra: Pick<OperatorSpec, "when" | "modes"> = {},
) {
  return defineOperator({
    id,
    keys,
    ...extra,
    run(ctx, targets) {
      convertTargets(ctx, targets, fn);
      ctx.markChanged(targets);
    },
  });
}

export const lowercase = caseOperator("lowercase", ["gu"], (s) =>
  inCase(s, lowerOf),
);
/** `ß` alone grows: `SS` (`:help gU`). */
export const uppercase = caseOperator("uppercase", ["gU"], (s) =>
  inCase(s, (ch) => (ch === "ß" ? "SS" : upperOf(ch))),
);
export const toggleCaseOperator = caseOperator(
  "toggleCase",
  ["g~"],
  toggleCase,
);
export const rot13Operator = caseOperator("rot13", ["g?"], rot13);

export const tildeOperator = caseOperator("tildeOperator", ["~"], toggleCase, {
  when: { option: tildeop, is: true },
  modes: ["normal"],
});

export const tildeAction = defineAction({
  id: "tilde",
  title: "文字の大文字と小文字を入れ替える",
  english: "Switch Case of Character",
  keys: ["~"],
  when: { option: tildeop, is: false },
  repeatable: true,
  run(ctx, count) {
    const { cursors } = ctx.cursors;
    // On an empty line there is nothing to do: a macro stops there.
    if (
      cursors.every((c) => ctx.buffer.getLineContent(c.head.lineNumber) === "")
    )
      ctx.fail();
    cursors.forEach(({ head }, index) => {
      const { lineNumber, column } = head;
      const text = ctx.buffer.getLineContent(lineNumber);
      const room = roomAt(ctx.buffer, ctx.cursors, index).end - 1;
      let end = column - 1;
      for (let n = 0; n < count && end < room; n++)
        end = nextGrapheme(text, end);
      if (end <= column - 1) return;
      const old = text.slice(column - 1, end);
      const out = toggleCase(old);
      if (out !== old) {
        ctx.edit(rangeInLine(lineNumber, column, end + 1), out);
      }
      ctx.placeCursor(index, { lineNumber, column: end + 1 });
    });
  },
});

export const tildeVisual = defineAlias({
  id: "tildeVisual",
  title: "選択範囲の大文字と小文字を入れ替える",
  english: "Switch Case of Selection",
  keys: ["~"],
  modes: ["visual"],
  to: "g~",
});
