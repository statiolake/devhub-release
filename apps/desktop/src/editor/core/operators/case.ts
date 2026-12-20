/**
 * Case operators (`:help case`): `gu` `gU` `g~` `g?` with their doubled
 * forms (`guu`, `gUU`, `g~~`, `g??`, and `gugu` etc., which the grammar
 * makes of an operator's own keys), `~` (`:help ~`), and `editor.tilde_operator`. Two
 * entries share `~`: the action while `editor.tilde_operator` is off, the operator while
 * it is on. In visual mode `~` is `g~` either way.
 */

import type { ChangeContext, OperatorTarget } from "../context";
import { tildeop } from "../options/o3";
import type { OperatorSpec } from "../registry";
import { defineAction, defineAlias, defineOperator } from "../registry";
import { rot13, toggleCase } from "../text";
import type { Range } from "../types";

/** The ranges of one target, each within a single line. */
function lineRanges(ctx: ChangeContext, target: OperatorTarget): Range[] {
  if (target.type === "block") return [...target.ranges];
  if (target.type === "line") {
    const out: Range[] = [];
    for (let l = target.startLine; l <= target.endLine; l++) {
      out.push({
        startLineNumber: l,
        startColumn: 1,
        endLineNumber: l,
        endColumn: ctx.buffer.getLineMaxColumn(l),
      });
    }
    return out;
  }
  const r = target.range;
  const out: Range[] = [];
  for (let l = r.startLineNumber; l <= r.endLineNumber; l++) {
    out.push({
      startLineNumber: l,
      startColumn: l === r.startLineNumber ? r.startColumn : 1,
      endLineNumber: l,
      endColumn:
        l === r.endLineNumber ? r.endColumn : ctx.buffer.getLineMaxColumn(l),
    });
  }
  return out;
}

function convertTarget(
  ctx: ChangeContext,
  target: OperatorTarget,
  fn: (s: string) => string,
): void {
  for (const range of lineRanges(ctx, target)) {
    if (range.startColumn >= range.endColumn) continue;
    const text = ctx.buffer
      .getLineContent(range.startLineNumber)
      .slice(range.startColumn - 1, range.endColumn - 1);
    const out = fn(text);
    if (out !== text) ctx.edit(range, out);
  }
  if (target.type === "char") {
    ctx.placeCursor(target.cursor, {
      lineNumber: target.range.startLineNumber,
      column: target.range.startColumn,
    });
  } else if (target.type === "block") {
    const first = target.ranges[0];
    ctx.placeCursor(target.cursor, {
      lineNumber: first.startLineNumber,
      column: first.startColumn,
    });
  } else {
    // 'nostartofline': up to the first line keeping the column; `guu` stays.
    const cursor = ctx.cursors.cursors[target.cursor];
    ctx.placeCursor(target.cursor, {
      lineNumber: target.startLine,
      x: cursor.wantX,
    });
  }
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
      for (const target of targets) convertTarget(ctx, target, fn);
    },
  });
}

export const lowercase = caseOperator("lowercase", ["gu"], (s) =>
  s.toLowerCase(),
);
export const uppercase = caseOperator("uppercase", ["gU"], (s) =>
  s.toUpperCase(),
);
export const toggleCaseOperator = caseOperator(
  "toggleCase",
  ["g~"],
  toggleCase,
);
export const rot13Operator = caseOperator("rot13", ["g?"], rot13);

/** `~` with `editor.tilde_operator` on: `g~` under its other key (`~~` is the line). */
export const tildeOperator = caseOperator("tildeOperator", ["~"], toggleCase, {
  when: { option: tildeop, is: true },
  modes: ["normal"],
});

/** `~` with `editor.tilde_operator` off: switch the case of `count` characters and move past them. */
export const tildeAction = defineAction({
  id: "tilde",
  title: "文字の大文字と小文字を入れ替える",
  english: "Switch Case of Character",
  keys: ["~"],
  when: { option: tildeop, is: false },
  repeatable: true,
  run(ctx, count) {
    const cursors = ctx.cursors.cursors;
    // Cursors sharing a line must not make overlapping edits: each stops where the next starts.
    const order = cursors
      .map((c, index) => ({ c, index }))
      .sort(
        (a, b) =>
          a.c.head.lineNumber - b.c.head.lineNumber ||
          a.c.head.column - b.c.head.column,
      );
    order.forEach(({ c, index }, i) => {
      const { lineNumber, column } = c.head;
      const text = ctx.buffer.getLineContent(lineNumber);
      let end = Math.min(text.length, column - 1 + count);
      const next = order[i + 1];
      if (next !== undefined && next.c.head.lineNumber === lineNumber) {
        end = Math.min(end, next.c.head.column - 1);
      }
      if (end <= column - 1) return;
      const old = text.slice(column - 1, end);
      const out = toggleCase(old);
      if (out !== old) {
        ctx.edit(
          {
            startLineNumber: lineNumber,
            startColumn: column,
            endLineNumber: lineNumber,
            endColumn: end + 1,
          },
          out,
        );
      }
      ctx.placeCursor(index, { lineNumber, column: end + 1 });
    });
  },
});

/** `~` in visual mode: `g~` on the selection, whatever `editor.tilde_operator` says. */
export const tildeVisual = defineAlias({
  id: "tildeVisual",
  title: "選択範囲の大文字と小文字を入れ替える",
  english: "Switch Case of Selection",
  keys: ["~"],
  modes: ["visual"],
  to: "g~",
});
