/**
 * Visual mode's other commands (`docs/editor-tasks.md` V3). Most are
 * operators bound in visual mode only, so the engine resolves the selection
 * of every cursor (charwise, linewise or block) to a target, merges the
 * overlapping ones, leaves visual mode, and `.` repeats them on the same
 * amount of text.
 *
 * - `J` `gJ` join the selected lines (at least two: one line joins with the
 *   next).
 * - `u` `U` are `gu` `gU` on the selection. (`~` is O3's, and `>` `<` `=`
 *   `gq` `gw` are the operators themselves: they act on selections.)
 * - Visual `r` is V2's (`visualBlock.ts`), for every visual mode.
 * - `p` `P` replace the selection with the register. `p` puts what it
 *   replaced in the unnamed register (and the numbered or small-delete
 *   one), `P` leaves the registers alone. A characterwise selection takes a
 *   linewise register on a line of its own between its two halves; a
 *   linewise one takes a characterwise register as a line. A count puts the
 *   text that many times. A block selection is V2's.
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
 * `@{reg}` in visual mode is R2's (macros).
 */

import type {
  ChangeContext,
  OperatorTarget,
  Pos,
  RegisterValue,
} from "../context";
import { nrformats } from "../options/a4";
import { defineAlias, defineOperator } from "../registry";
import { escapeRegExp, searchCount } from "../motions/searchWord";
import { lastSearch, searchHistory } from "../search";
import { pushHistory } from "../../../model/lineHistory";
import { targetText } from "../targets";
import { addToNumber, previousGrapheme } from "../text";
import { joinLines, type JoinRequest } from "./join";

// ---- the lines of a target -------------------------------------------------------

/** The text selected on one line: columns are 1-based, the end exclusive. */
interface Segment {
  readonly line: number;
  readonly startColumn: number;
  readonly endColumn: number;
}

/** The first and last line a target covers (a charwise one ending at a line start stops above it). */
function lineSpan(target: OperatorTarget): { first: number; last: number } {
  if (target.type === "line")
    return { first: target.startLine, last: target.endLine };
  if (target.type === "block") {
    return {
      first: target.ranges[0].startLineNumber,
      last: target.ranges[target.ranges.length - 1].startLineNumber,
    };
  }
  const { range } = target;
  const stops =
    range.endLineNumber > range.startLineNumber && range.endColumn === 1;
  return {
    first: range.startLineNumber,
    last: stops ? range.endLineNumber - 1 : range.endLineNumber,
  };
}

/** What a target selects on each of its lines. */
function segments(ctx: ChangeContext, target: OperatorTarget): Segment[] {
  if (target.type === "block") {
    return target.ranges.map((r) => ({
      line: r.startLineNumber,
      startColumn: r.startColumn,
      endColumn: r.endColumn,
    }));
  }
  const { first, last } = lineSpan(target);
  const out: Segment[] = [];
  for (let line = first; line <= last; line++) {
    const max = ctx.buffer.getLineMaxColumn(line);
    if (target.type === "line") {
      out.push({ line, startColumn: 1, endColumn: max });
      continue;
    }
    const { range } = target;
    out.push({
      line,
      startColumn: line === range.startLineNumber ? range.startColumn : 1,
      endColumn:
        line === range.endLineNumber && range.endColumn !== 1
          ? Math.min(range.endColumn, max)
          : max,
    });
  }
  return out;
}

/** Where a target starts. */
function startOf(target: OperatorTarget): Pos {
  if (target.type === "line")
    return { lineNumber: target.startLine, column: 1 };
  const range = target.type === "block" ? target.ranges[0] : target.range;
  return { lineNumber: range.startLineNumber, column: range.startColumn };
}

// ---- J gJ --------------------------------------------------------------------------

function joinOperator(id: string, key: string, spaces: boolean) {
  return defineOperator({
    id,
    keys: [key],
    modes: ["visual"],
    run(ctx, targets) {
      const requests: JoinRequest[] = targets.map((target) => {
        const { first, last } = lineSpan(target);
        return {
          cursor: target.cursor,
          line: first,
          count: last - first + 1,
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

/** Replace `target` with `lines` (`count` times); the cursor goes where a put leaves it. */
function replaceTarget(
  ctx: ChangeContext,
  target: OperatorTarget,
  put: RegisterValue["type"],
  lines: readonly string[],
  count: number,
): void {
  if (target.type === "block") {
    ctx.error("E353: 矩形選択の置き換えは矩形ビジュアルモードで行います");
    return;
  }
  if (target.type === "line") {
    const body = Array.from({ length: count }, () => lines)
      .flat()
      .join("\n");
    const edit = ctx.edit(
      {
        startLineNumber: target.startLine,
        startColumn: 1,
        endLineNumber: target.endLine,
        endColumn: ctx.buffer.getLineMaxColumn(target.endLine),
      },
      body,
    );
    ctx.placeCursor(target.cursor, (after) => {
      const line = after.rangeOf(edit).startLineNumber;
      return {
        lineNumber: line,
        column:
          /^[ \t]*/u.exec(after.buffer.getLineContent(line))![0].length + 1,
      };
    });
    return;
  }
  if (put === "line") {
    const body = Array.from({ length: count }, () => lines)
      .flat()
      .join("\n");
    const edit = ctx.edit(target.range, `\n${body}\n`);
    ctx.placeCursor(target.cursor, (after) => {
      const line = after.rangeOf(edit).startLineNumber + 1;
      return {
        lineNumber: line,
        column:
          /^[ \t]*/u.exec(after.buffer.getLineContent(line))![0].length + 1,
      };
    });
    return;
  }
  const text = lines.join("\n").repeat(count);
  const edit = ctx.edit(target.range, text);
  ctx.placeCursor(target.cursor, (after) => {
    const range = after.rangeOf(edit);
    const start = {
      lineNumber: range.startLineNumber,
      column: range.startColumn,
    };
    if (text === "" || lines.length > 1) return start;
    const last = after.buffer.getLineContent(range.endLineNumber);
    return {
      lineNumber: range.endLineNumber,
      column: previousGrapheme(last, range.endColumn - 1) + 1,
    };
  });
}

function visualPut(id: string, key: string, keepRegister: boolean) {
  return defineOperator({
    id,
    keys: [key],
    modes: ["visual"],
    run(ctx, targets) {
      const value = ctx.registers.get(ctx.register);
      if (!value) {
        ctx.error(`E353: レジスタ ${ctx.register ?? '"'} には何もありません`);
        return;
      }
      if (value.type === "block") {
        ctx.error(
          "E353: 矩形レジスタの貼り付けは矩形ビジュアルモードで行います",
        );
        return;
      }
      if (targets.some((t) => t.type === "block")) {
        ctx.error("E353: 矩形選択の置き換えは矩形ビジュアルモードで行います");
        return;
      }
      const each = ctx.registers.forPut(value, targets.length);
      const count = ctx.count ?? 1;
      if (!keepRegister) {
        ctx.registers.delete(undefined, {
          type: targets[0].type,
          values: targets.map((t) => targetText(ctx.buffer, t)),
        });
      }
      targets.forEach((target, i) => {
        replaceTarget(ctx, target, value.type, each[i].values[0], count);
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
        ctx.error("E348: カーソルの位置に文字列がありません");
        return;
      }
      ctx.set(searchHistory, pushHistory(ctx.get(searchHistory), pattern));
      ctx.set(lastSearch, {
        pattern,
        backwards,
        offset: undefined,
        noSmartcase: true,
      });
      const places: [number, Pos][] = [];
      for (const target of targets) {
        const at = searchCount(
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
      const formats = ctx.option(nrformats).split(",");
      const step = (ctx.count ?? 1) * sign;
      let changed = false;
      for (const target of targets) {
        let found = 0;
        for (const seg of segments(ctx, target)) {
          const text = ctx.buffer
            .getLineContent(seg.line)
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
            {
              startLineNumber: seg.line,
              startColumn: seg.startColumn + edit.start,
              endLineNumber: seg.line,
              endColumn: seg.startColumn + edit.end,
            },
            edit.text,
          );
        }
        ctx.placeCursor(target.cursor, startOf(target));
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
