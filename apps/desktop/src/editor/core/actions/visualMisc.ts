/**
 * Visual mode's other commands. Most are
 * operators bound in visual mode only, so the engine resolves the selection
 * of every cursor (charwise, linewise or block) to a target, merges the
 * overlapping ones, leaves visual mode, and `.` repeats them on the same
 * amount of text.
 *
 * - `J` `gJ` join the selected lines (at least two: one line joins with the
 *   next).
 * - `u` `U` are `gu` `gU` on the selection. (`~` `>` `<` `=` `gq` `gw`
 *   are the operators themselves: they act on selections.)
 * - Visual `r` is in `visualBlock.ts`, for every visual mode.
 * - `p` `P` replace the selection with the register. `p` puts what it
 *   replaced in the unnamed register (and the numbered or small-delete
 *   one), `P` leaves the registers alone. A characterwise selection takes a
 *   linewise register on a line of its own between its two halves; a
 *   linewise one takes a characterwise or block register as lines. In a
 *   block selection one line of text goes in every row, more of them in the
 *   first alone, and a linewise register below the block (`P`: above it). A
 *   block register goes row by row in a block's rows, in one column from a
 *   characterwise selection's start. A count puts the text that many times.
 * - `*` `#` search for the selected text, as it is (no regular expression,
 *   no word boundary), from the start of each selection: the last search
 *   becomes it, and every cursor goes to its own next (previous) match.
 * - `<C-a>` `<C-x>` add or subtract the count to the first number on each
 *   selected line (within the selected text: a characterwise selection
 *   covers only its part of the first and last line, a block its columns);
 *   `g<C-a>` `g<C-x>` add it progressively (the first number by 1 count, the
 *   next by 2, and so on, over the lines that have a number). The cursor
 *   goes to the start of the selection.
 *
 * `@{reg}` in visual mode is `macro.ts`'s.
 */

import { toLineOf } from "../change";
import { rangeInLine } from "../../../model/rangeInLine";
import { escapeRegExp } from "../../../model/regExp";
import { wholeLines } from "../lineSpans";
import { vimError } from "../../../model/vimErrors";
import type {
  ChangeContext,
  OperatorTarget,
  Pos,
  RegisterValue,
} from "../context";
import { valueToPut, placeAtPut, putBlock, putLines } from "./put";
import { defineAlias, defineOperator } from "../registry";
import { nthMatch } from "../motions/searchWord";
import { searchForText } from "../search";
import {
  targetText,
  targetsValue,
  linesOf,
  startOf,
  targetSpans,
} from "../targets";
import { addToNumber } from "../text";
import { isEmptyRange, type Range } from "../types";
import { joinLines, type JoinRequest } from "./join";
import { numberFormats } from "./increment";

// ---- J gJ --------------------------------------------------------------------------

function joinOperator(id: string, key: string, spaces: boolean) {
  return defineOperator({
    id,
    keys: [key],
    modes: ["visual"],
    run(ctx, targets) {
      const requests: JoinRequest[] = targets.map((target) => {
        const { start, end } = linesOf(target);
        return {
          cursor: target.cursor,
          line: start,
          count: end - start + 1,
          clamp: false,
        };
      });
      joinLines(ctx, requests, spaces);
    },
  });
}

export const visualJoin = joinOperator("visualJoin", "J", true);
export const visualJoinRaw = joinOperator("visualJoinRaw", "gJ", false);

// ---- u U ---------------------------------------------------------------------------

export const visualLowercase = defineAlias({
  id: "visualLowercase",
  title: "選択範囲を小文字にする",
  english: "Lowercase Selection",
  keys: ["u"],
  modes: ["visual"],
  to: "gu",
});

export const visualUppercase = defineAlias({
  id: "visualUppercase",
  title: "選択範囲を大文字にする",
  english: "Uppercase Selection",
  keys: ["U"],
  modes: ["visual"],
  to: "gU",
});

// ---- p P ---------------------------------------------------------------------------

/** The ranges of text in `target`, none of whole lines. */
function rangesOf(target: OperatorTarget): readonly Range[] {
  if (target.type === "line") return [];
  return target.type === "block" ? target.ranges : [target.range];
}

/** Replace `target` with `lines` (`count` times); the cursor goes where a put leaves it. */
function replaceTarget(
  ctx: ChangeContext,
  target: OperatorTarget,
  put: RegisterValue["type"],
  lines: readonly string[],
  count: number,
  before: boolean,
  taken: Range[],
): void {
  if (put === "block" && target.type !== "line") {
    const ranges = rangesOf(target);
    const at = startOf(target);
    const kind = { before: true };
    putBlock(ctx, target.cursor, at, lines, count, kind, taken, ranges);
    return;
  }
  if (target.type === "block") {
    if (put === "line") {
      for (const range of target.ranges) ctx.edit(range, "");
      const at = {
        lineNumber: before ? target.lines.start : target.lines.end,
        column: 1,
      };
      putLines(ctx, target.cursor, at, lines, count, { before });
      return;
    }
    // One line of text goes in every row the block reaches, more of them in
    // the first alone.
    const text = lines.join("\n").repeat(count);
    const [first, ...rest] = target.ranges;
    for (const range of rest)
      if (!isEmptyRange(range)) ctx.edit(range, lines.length === 1 ? text : "");
    placeAtPut(ctx, target.cursor, ctx.edit(first, text), lines, text);
    return;
  }
  const body = Array.from({ length: count }, () => lines)
    .flat()
    .join("\n");
  if (target.type === "line") {
    const edit = ctx.edit(wholeLines(ctx.buffer, target.lines), body);
    ctx.placeCursor(target.cursor, toLineOf(edit));
    return;
  }
  if (put === "line") {
    const edit = ctx.edit(target.range, `\n${body}\n`);
    ctx.placeCursor(target.cursor, toLineOf(edit, 1));
    return;
  }
  const text = lines.join("\n").repeat(count);
  placeAtPut(ctx, target.cursor, ctx.edit(target.range, text), lines, text);
}

function visualPut(id: string, key: string, keepRegister: boolean) {
  return defineOperator({
    id,
    keys: [key],
    modes: ["visual"],
    run(ctx, targets) {
      const value = valueToPut(ctx);
      if (!value) return;
      const each = ctx.registers.forPut(value, targets.length);
      const count = ctx.count ?? 1;
      if (!keepRegister) {
        ctx.registers.delete(undefined, targetsValue(ctx.buffer, targets));
      }
      const taken = targets.flatMap(rangesOf);
      targets.forEach((target, i) => {
        replaceTarget(
          ctx,
          target,
          value.type,
          each[i].values[0],
          count,
          keepRegister,
          taken,
        );
      });
    },
  });
}

export const visualPutReplace = visualPut("visualPut", "p", false);
export const visualPutKeep = visualPut("visualPutKeep", "P", true);

// ---- * # ---------------------------------------------------------------------------

function visualSearch(id: string, key: string, backwards: boolean) {
  return defineOperator({
    id,
    keys: [key],
    modes: ["visual"],
    repeatable: false,
    run(ctx, targets) {
      const primary =
        targets.find((t) => t.cursor === ctx.cursors.primary) ?? targets[0];
      const pattern = escapeRegExp(targetText(ctx.buffer, primary).join("\n"));
      if (pattern === "") {
        ctx.error(vimError.noStringUnderCursor);
        return;
      }
      searchForText(ctx, pattern, backwards);
      const places: [number, Pos][] = [];
      for (const target of targets) {
        const at = nthMatch(
          ctx,
          pattern,
          backwards,
          startOf(target),
          ctx.count ?? 1,
        );
        if (at === undefined) return;
        places.push([target.cursor, at]);
      }
      ctx.markJump();
      for (const [cursor, at] of places) ctx.placeCursor(cursor, at);
    },
  });
}

export const visualSearchForward = visualSearch("visualSearch", "*", false);
export const visualSearchBackward = visualSearch(
  "visualSearchBackward",
  "#",
  true,
);

// ---- CTRL-A CTRL-X g CTRL-A g CTRL-X ------------------------------------------------

function visualAdd(
  id: string,
  key: string,
  sign: 1 | -1,
  progressive: boolean,
) {
  return defineOperator({
    id,
    keys: [key],
    modes: ["visual"],
    run(ctx, targets) {
      const formats = numberFormats(ctx);
      const step = (ctx.count ?? 1) * sign;
      let changed = false;
      for (const target of targets) {
        let found = 0;
        for (const seg of targetSpans(ctx, target)) {
          const text = ctx.buffer
            .getLineContent(seg.startLineNumber)
            .slice(seg.startColumn - 1, seg.endColumn - 1);
          const edit = addToNumber(
            text,
            0,
            progressive ? step * (found + 1) : step,
            formats,
          );
          if (!edit) continue;
          found++;
          changed = true;
          ctx.edit(
            rangeInLine(
              seg.startLineNumber,
              seg.startColumn + edit.start,
              seg.startColumn + edit.end,
            ),
            edit.text,
          );
        }
        ctx.placeCursor(target.cursor, target.start);
      }
      if (!changed) ctx.fail();
    },
  });
}

export const visualIncrement = visualAdd("visualIncrement", "<C-a>", 1, false);
export const visualDecrement = visualAdd("visualDecrement", "<C-x>", -1, false);
export const visualIncrementProgressive = visualAdd(
  "visualIncrementProgressive",
  "g<C-a>",
  1,
  true,
);
export const visualDecrementProgressive = visualAdd(
  "visualDecrementProgressive",
  "g<C-x>",
  -1,
  true,
);
