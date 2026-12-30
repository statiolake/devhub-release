/** What an operator covers at each cursor (`docs/editor.md` "The registries"). */

import { lineEnd, type Lines } from "./buffer";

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

import {
  isVisual,
  order,
  type Amount,
  type Pos,
  rangeEnd,
  type CursorSet,
} from "./types";
import { Run } from "./run";
import { headOfAmount } from "./amount";
import { linesSelected } from "./lineSpans";

export function normaliseResult(result: Pos | MotionResult): MotionResult {
  return "pos" in result ? result : { pos: result };
}

export function hasJumped(entry: MotionEntry, run: Run): boolean {
  return entry.jump === true || run.jumped !== false;
}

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

export const cursorsMoved = (
  entry: MotionEntry,
  count: number | undefined,
  set: CursorSet,
): readonly number[] =>
  isAbsolute(entry, count) ? [set.primary] : [...set.cursors.keys()];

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
        push(amountTarget(core.buffer, c.head, target, tabSize), i, {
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
      for (const i of cursorsMoved(entry, command.count, set)) {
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

function amountTarget(
  lines: Lines,
  head: Pos,
  amount: Amount,
  tabSize: number,
): TypedRange {
  const selected = {
    anchor: head,
    head: headOfAmount(lines, head, amount, tabSize),
  };
  if (amount.mode !== "visualBlock")
    return selectionTarget(
      lines,
      { ...selected, wantX: 0 },
      amount.mode,
      tabSize,
    );
  // As wide as it was: its last line may be too short to say so.
  const left = cellSpan(lines, head, tabSize).start;
  return blockOfCells(
    lines,
    linesSelected(selected),
    left,
    left + amount.columns,
    tabSize,
    amount.toEol,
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
  // Vim's lines are up to where the object ends, that line too where it ends at its start (`dVas`).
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
  const start = startOf(found);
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
