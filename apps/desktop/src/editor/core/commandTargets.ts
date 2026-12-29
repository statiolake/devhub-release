/**
 * What an operator covers at each cursor (`docs/editor.md` "The
 * registries"), by the kind of its target: a motion, a text object, the
 * line, the selection, and the amount `.` repeats.
 */

import { graphemes } from "../../model/graphemes";
import { lineEnd, lineWithin } from "./buffer";
import { clampPos } from "./cursors";
import type { MotionResult, OperatorTarget, TypedRange } from "./context";
import type { EngineCore } from "./engineCore";
import type { Command, Forced, Target } from "./parser";
import type { MotionEntry } from "./registry";
import { lineStep, shownAsOne } from "./closedFold";
import {
  afterGrapheme,
  blockBetween,
  blockOfCells,
  cellSpan,
  lastCovered,
  motionTarget,
  selectionStart,
  selectionTarget,
  startOf,
  charRange,
  firstNonBlankOf,
} from "./targets";
import { nextGrapheme, vcolOf } from "./text";
import {
  primaryOf,
  isVisual,
  order,
  type Pos,
  rangeStart,
  rangeEnd,
} from "./types";
import { Run } from "./run";

export function normaliseResult(result: Pos | MotionResult): MotionResult {
  return "pos" in result ? result : { pos: result };
}

/** Whether what the motion did is a jump: its own kind, or what this run of it says. */
export function hasJumped(entry: MotionEntry, run: Run): boolean {
  return entry.jump === true || run.jumped;
}

/** Whether a motion's result is in another buffer than the engine's. */
export function leavesBuffer(result: MotionResult, core: EngineCore): boolean {
  return result.buffer !== undefined && result.buffer !== core.buffer.id;
}

export function isAbsolute(
  entry: MotionEntry,
  count: number | undefined,
): boolean {
  return typeof entry.absolute === "function"
    ? entry.absolute(count)
    : (entry.absolute ?? false);
}

/**
 * Lines as an operator takes them: a closed fold at either end whole, as
 * the one line it is shown as (`dd` on one deletes what it hides).
 */
function overFolds(
  core: EngineCore,
  { lines: { start, end } }: Extract<TypedRange, { type: "line" }>,
): TypedRange {
  return {
    type: "line",
    lines: {
      start: shownAsOne(core.view, core.buffer, start).start,
      end: shownAsOne(core.view, core.buffer, end).end,
    },
  };
}

/** One target at each cursor, by the target kind. */
export function targetsOf(
  command: Extract<Command, { kind: "operator" }>,
  run: Run,
): OperatorTarget[] {
  const { core, services } = run;
  const target: Target = command.target;
  const set = core.cursors;
  const count = command.count ?? 1;
  const tabSize = core.buffer.getOptions().tabSize;
  const out: OperatorTarget[] = [];
  const push = (
    range: TypedRange | undefined,
    cursor: number,
    extra: Partial<OperatorTarget> = {},
  ) => {
    if (range)
      out.push({
        ...(range.type === "line" ? overFolds(core, range) : range),
        cursor,
        start: startOf(range),
        ...extra,
      } as OperatorTarget);
  };
  switch (target.kind) {
    case "selection": {
      const mode = core.mode;
      if (!isVisual(mode))
        throw new Error("execute: a selection target outside visual mode");
      set.cursors.forEach((c, i) =>
        push(selectionTarget(core.buffer, c, mode, tabSize), i, {
          visual: true,
          start: selectionStart(core.buffer, c, mode, tabSize),
        }),
      );
      break;
    }
    case "amount":
      set.cursors.forEach((c, i) =>
        push(amountTarget(core, c.head, target, tabSize), i, {
          visual: true,
          start: c.head,
        }),
      );
      break;
    case "line":
      set.cursors.forEach((c, i) => {
        const startLine = c.head.lineNumber;
        // As far down as `j` goes, and no command where it cannot (`2dd` on the last line).
        const endLine =
          count === 1 ? startLine : lineStep(run, startLine, count - 1);
        if (endLine === undefined) return;
        push({ type: "line", lines: { start: startLine, end: endLine } }, i, {
          // The cursor goes to the last line's first non-blank, as `_` does.
          start: order(c.head, firstNonBlankOf(core.buffer, endLine))[0],
          doubled: true,
        });
      });
      break;
    case "motion": {
      const entry = services.registry.motion(target.id);
      const motionRun = new Run(core, services, {
        command,
        operator: command.id,
        forced: target.forced,
      });
      const indices = isAbsolute(entry, command.count)
        ? [set.primary]
        : set.cursors.map((_, i) => i);
      for (const i of indices) {
        const cursor = set.cursors[i];
        const raw = entry.run(motionRun, cursor, count);
        if (raw === undefined) continue;
        const result = normaliseResult(raw);
        if (result.defer !== undefined) {
          result.defer.cancel();
          throw new Error(
            `execute: motion ${entry.id} deferred after the operator ${command.id}`,
          );
        }
        if (leavesBuffer(result, core)) {
          throw new Error(
            `execute: motion ${entry.id} went to another buffer after the operator ${command.id}`,
          );
        }
        // Stopped short: Vim's beep cancels the operator at this cursor.
        if (result.partial === true) continue;
        push(
          motionTarget(
            core.buffer,
            cursor.head,
            result.pos,
            result.type ?? entry.type,
            target.forced,
            tabSize,
            result.noExclusiveAdjust === true,
          ),
          i,
          {
            motion: entry.id,
            ...(target.forced === "<C-v>"
              ? {}
              : { start: order(cursor.head, result.pos)[0] }),
            ...(entry.numbered ? { numbered: true } : {}),
            ...(target.forced ? { forced: target.forced } : {}),
          },
        );
      }
      if (motionRun.failed) run.failed = true;
      if (hasJumped(entry, motionRun)) run.markJump();
      break;
    }
    case "textObject": {
      const entry = services.registry.textObject(target.id);
      const objectRun = new Run(core, services, {
        command,
        operator: command.id,
        forced: target.forced,
        objectKind: target.objectKind,
      });
      set.cursors.forEach((cursor, i) => {
        const range = entry.run(objectRun, cursor, count, target.objectKind);
        if (!range) return;
        push(
          forceObject(core, range, target.forced, tabSize),
          i,
          target.forced ? { forced: target.forced } : {},
        );
      });
      if (objectRun.failed) run.failed = true;
      break;
    }
  }
  return out;
}

/** A visual operator's command as `.` repeats it: the amount the primary selection covered. */
export function amountOf(
  core: EngineCore,
  command: Extract<Command, { kind: "operator" }>,
): Command {
  const mode = core.mode;
  if (!isVisual(mode))
    throw new Error("execute: an amount is a visual selection's");
  const c = primaryOf(core.cursors);
  const [start, end] = order(c.anchor, c.head);
  const lines = end.lineNumber - start.lineNumber;
  let columns: number;
  if (mode === "visualBlock") {
    // The block's width in cells, from its corners (a short line between
    // them does not narrow it).
    const tabSize = core.buffer.getOptions().tabSize;
    const a = cellSpan(core.buffer, c.anchor, tabSize);
    const b = cellSpan(core.buffer, c.head, tabSize);
    columns = Math.max(a.end, b.end) - Math.min(a.start, b.start);
    if (c.wantX === "eol") {
      return {
        ...command,
        target: { kind: "amount", mode, lines, columns, toEol: true },
      };
    }
  } else if (lines === 0) {
    const text = core.buffer.getLineContent(start.lineNumber);
    columns =
      graphemes(text.slice(start.column - 1, end.column - 1)).length + 1;
  } else {
    columns = end.column;
  }
  return { ...command, target: { kind: "amount", mode, lines, columns } };
}

/** The same amount of text from `head`, for `.` after a visual operator. */
function amountTarget(
  core: EngineCore,
  head: Pos,
  amount: Extract<Target, { kind: "amount" }>,
  tabSize: number,
): TypedRange {
  const last = lineWithin(core.buffer, head.lineNumber + amount.lines);
  if (amount.mode === "visualLine") {
    return { type: "line", lines: { start: head.lineNumber, end: last } };
  }
  if (amount.mode === "visualBlock") {
    const left = vcolOf(
      core.buffer.getLineContent(head.lineNumber),
      head.column - 1,
      tabSize,
    );
    return blockOfCells(
      core.buffer,
      { start: head.lineNumber, end: last },
      left,
      left + amount.columns,
      tabSize,
      amount.toEol === true,
    );
  }
  let end: Pos;
  if (amount.lines === 0) {
    // The start of the `columns`th grapheme from the head, or of the last.
    const text = core.buffer.getLineContent(head.lineNumber);
    let at = head.column - 1;
    for (let k = 1; k < amount.columns && at < text.length; k++) {
      const next = nextGrapheme(text, at);
      if (next >= text.length) break;
      at = next;
    }
    end = { lineNumber: head.lineNumber, column: at + 1 };
  } else {
    const column = Math.max(1, amount.columns);
    end = clampPos(core.buffer, { lineNumber: last, column }, "normal");
  }
  return selectionTarget(
    core.buffer,
    { anchor: head, head: end, wantX: 0 },
    "visual",
    tabSize,
  );
}

/** A text object's range under a forced motion (`dVip` is as `dip`; `dvj`-like forcing of objects). */
function forceObject(
  core: EngineCore,
  found: TypedRange,
  forced: Forced | undefined,
  tabSize: number,
): TypedRange {
  if (forced === undefined || found.type === "block") return found;
  if (forced === "V") {
    return found.type === "line"
      ? found
      : {
          type: "line",
          lines: {
            start: found.range.startLineNumber,
            end: found.range.endLineNumber,
          },
        };
  }
  const start: Pos =
    found.type === "line"
      ? { lineNumber: found.lines.start, column: 1 }
      : rangeStart(found.range);
  const end: Pos =
    found.type === "line"
      ? afterGrapheme(core.buffer, lineEnd(core.buffer, found.lines.end))
      : rangeEnd(found.range);
  if (forced === "<C-v>")
    return blockBetween(
      core.buffer,
      start,
      lastCovered(core.buffer, start, end),
      tabSize,
    );
  return found.type === "line" ? charRange(start, end) : found;
}
