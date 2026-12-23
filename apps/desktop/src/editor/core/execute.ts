/**
 * The registries' executor: a resolved `Command` run through its entry with
 * its context (`run.ts`; `docs/editor.md` "The registries", "Multiple
 * cursors").
 *
 * - A motion runs at every cursor (at the primary alone, and the cursors
 *   collapse to it, when it is `absolute`); a cursor where it fails stays,
 *   one where it stopped short (`partial`) moves, and the command fails
 *   only if it failed or stopped short at every cursor. In visual mode it
 *   moves the heads.
 * - An operator gets one target per cursor (`targets.ts`), overlapping
 *   ones merged, and runs once. In visual mode the targets are the
 *   selections, and the command ends visual mode (unless it starts insert
 *   mode).
 * - A text object in visual mode sets each selection to the text it gives
 *   (a linewise one makes the mode linewise, a charwise one in linewise
 *   visual mode charwise); after an operator it is the target.
 * - An action runs once with the count; an insert-mode entry once.
 *
 * Every edit of a command goes into one `Change` (`change.ts`): one batch,
 * one undo step, the cursors after.
 */

import { UNRESOLVED } from "./change";
import type { ChangeContext, MotionResult } from "./context";
import { clampPos } from "./cursors";
import type { EngineCore, Outcome } from "./engineCore";
import { DEADLINE_MS, type JumpLocation, type PendingAnswer } from "./pending";
import type { Command, FeedPart } from "./parser";
import type { MotionEntry } from "./registry";
import { lastCovered, mergeTargets } from "./targets";
import {
  isTyping,
  comparePos,
  isVisual,
  posEquals,
  rangeEnd,
  rangeStart,
  type BufferId,
  type Cursor,
  type Pos,
} from "./types";
import { jumpToBuffer } from "../session/buffers";
import type { ExecutorServices } from "./services";
import { Run, finish, emitJump, resolveWantX, jumpTo } from "./run";
import {
  normaliseResult,
  isAbsolute,
  targetsOf,
  amountOf,
} from "./commandTargets";

// ---- the command kinds -------------------------------------------------------

function runMotion(
  command: Extract<Command, { kind: "motion" }>,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  const entry = services.registry.motion(command.id);
  const run = new Run(core, services, { command });
  const count = command.count ?? 1;
  const visual = isVisual(core.mode);
  const set = core.cursors;
  const absolute = isAbsolute(entry, command.count);
  const indices = absolute ? [set.primary] : set.cursors.map((_, i) => i);
  const moved: (Cursor | undefined)[] = set.cursors.map(() => undefined);
  const deferred = new Map<number, PendingAnswer<JumpLocation>>();
  let succeeded = false;
  for (const i of indices) {
    const cursor = set.cursors[i];
    const raw = entry.run(run, cursor, count);
    if (raw === undefined) continue;
    const result = normaliseResult(raw);
    if (result.defer !== undefined) {
      deferred.set(i, result.defer);
      continue;
    }
    if (result.buffer !== undefined && result.buffer !== core.buffer.id) {
      return jumpToOtherBuffer(entry, result, run, core);
    }
    if (result.partial !== true) succeeded = true;
    const head = clampPos(core.buffer, result.pos, core.mode);
    const wantX =
      result.wantX ??
      (entry.wantX === "keep"
        ? cursor.wantX
        : entry.wantX === "eol"
          ? "eol"
          : core.view.xOf(head));
    moved[i] = { head, anchor: visual ? cursor.anchor : head, wantX };
  }
  if (deferred.size > 0) return deferMotion(entry, deferred, run, core);
  if (run.failed || moved.every((m) => m === undefined))
    return { failed: true };
  const primary = set.cursors[set.primary];
  const newPrimary = moved[set.primary];
  if (
    (entry.jump || run.jumped) &&
    newPrimary &&
    !posEquals(newPrimary.head, primary.head)
  ) {
    emitJump(core, set);
  }
  if (absolute) {
    core.setCursors({ cursors: [moved[set.primary] as Cursor], primary: 0 });
  } else {
    core.setCursors({
      cursors: set.cursors.map((c, i) => moved[i] ?? c),
      primary: set.primary,
    });
  }
  if (newPrimary) entry.landed?.(run, newPrimary.head);
  return { failed: !succeeded };
}

/** A motion's result in another buffer (`MotionResult.buffer`): the jump, then the window shows it. */
function jumpToOtherBuffer(
  entry: MotionEntry,
  result: MotionResult,
  run: Run,
  core: EngineCore,
): Outcome {
  const buffer = result.buffer as BufferId;
  if (!isAbsolute(entry, run.count) || isVisual(core.mode)) {
    throw new Error(
      `execute: motion ${entry.id} went to another buffer, but it is not absolute or this is visual mode`,
    );
  }
  if (run.failed) return { failed: true };
  if (entry.jump || run.jumped) emitJump(core, core.cursors);
  const port = run.session;
  port.apply(
    jumpToBuffer(port.state, {
      window: port.window,
      cursors: core.cursors,
      buffer,
      pos: result.pos,
    }),
  );
  return { failed: run.failed };
}

/**
 * A motion whose answer comes later (`MotionResult.defer`): the primary's
 * (or the first) is waited for, the others cancelled; then one cursor
 * jumps there.
 */
function deferMotion(
  entry: MotionEntry,
  deferred: ReadonlyMap<number, PendingAnswer<JumpLocation>>,
  run: Run,
  core: EngineCore,
): Outcome {
  const primary = core.cursors.primary;
  const chosen = deferred.get(primary) ?? [...deferred.values()][0];
  for (const one of deferred.values()) if (one !== chosen) one.cancel();
  if (isVisual(core.mode)) {
    chosen.cancel();
    throw new Error(`execute: motion ${entry.id} deferred in visual mode`);
  }
  if (run.failed) {
    chosen.cancel();
    return { failed: true };
  }
  run.awaitResult(chosen, (ctx, to) => jumpTo(ctx as Run, to), {
    deadlineMs: DEADLINE_MS.short,
  });
  return { failed: run.failed };
}

function runVisualTextObject(
  command: Extract<Command, { kind: "textObject" }>,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  const entry = services.registry.textObject(command.id);
  const run = new Run(core, services, {
    command,
    objectKind: command.objectKind,
  });
  const count = command.count ?? 1;
  const set = core.cursors;
  let linewise = false;
  const cursors = set.cursors.map((cursor) => {
    const range = entry.run(run, cursor, count, command.objectKind);
    if (!range) return undefined;
    if (range.type === "block")
      throw new Error(`text object ${entry.id} gave a block`);
    // A selection whose head is before its anchor, extended backward by an
    // object that keeps the direction: its head stays at the start.
    const backward =
      entry.keepsDirection === true &&
      comparePos(cursor.head, cursor.anchor) < 0;
    let first: Pos;
    let last: Pos;
    if (range.type === "line") {
      linewise = true;
      first = { lineNumber: range.startLine, column: 1 };
      last = {
        lineNumber: range.endLine,
        column: core.buffer.getLineMaxColumn(range.endLine),
      };
    } else {
      first = rangeStart(range.range);
      last = lastCovered(core.buffer, first, rangeEnd(range.range));
    }
    return {
      anchor: backward ? last : first,
      head: backward ? first : last,
      wantX: UNRESOLVED as number | "eol",
    };
  });
  if (run.failed || cursors.every((c) => c === undefined))
    return { failed: true };
  // A linewise object makes the mode linewise, a charwise one charwise
  // (`Viw`, as Vim's current_word and current_block set 'v').
  if (linewise && core.mode === "visual") core.setMode("visualLine");
  else if (!linewise && core.mode === "visualLine") core.setMode("visual");
  core.setCursors(
    resolveWantX(core, {
      cursors: set.cursors.map((c, i) => cursors[i] ?? c),
      primary: set.primary,
    }),
  );
  return { failed: false };
}

function runOperator(
  command: Extract<Command, { kind: "operator" }>,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  const entry = services.registry.operator(command.id);
  const run = new Run(core, services, { command });
  run.modeBy = command.id;
  const targets = mergeTargets(targetsOf(command, run, core, services));
  if (targets.length === 0 || run.failed) {
    if (isVisual(core.mode)) core.setMode("done", command.id);
    return { failed: true };
  }
  entry.run(run, targets);
  if (
    isVisual(core.mode) &&
    run.modeAfter === undefined &&
    run.insertAfter === undefined
  ) {
    run.enterMode("normal");
  }
  const record =
    command.target.kind === "selection" ? amountOf(core, command) : undefined;
  finish(run, core);
  return {
    failed: run.failed,
    repeatable: entry.repeatable ?? true,
    record,
  };
}

function runAction(
  command: Extract<Command, { kind: "action" }>,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  const entry = services.registry.action(command.id);
  const run = new Run(core, services, { command });
  entry.run(run, command.count ?? 1);
  finish(run, core);
  return { failed: run.failed, repeatable: entry.repeatable ?? false };
}

function runInsert(
  command: Extract<Command, { kind: "insert" }>,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  const entry = services.registry.insertAction(command.id);
  const run = new Run(core, services, { command });
  entry.run(run);
  // In insert mode Monaco's cursors are the authority: take where its
  // primitives left them, unless the entry placed them itself.
  if (!run.change.touched && isTyping(core.mode)) {
    core.setCursors(core.placesToSet(core.insert.cursors()));
  }
  finish(run, core);
  return { failed: run.failed };
}

/** Run a resolved command through its entry. */
export function execute(
  command: Command,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  // `"$` names no register: the command fails, as Vim beeps.
  if (
    command.register !== undefined &&
    !services.registers.isValid(command.register)
  ) {
    return { failed: true };
  }
  switch (command.kind) {
    case "motion":
      return runMotion(command, core, services);
    case "textObject":
      return runVisualTextObject(command, core, services);
    case "operator":
      return runOperator(command, core, services);
    case "action":
      return runAction(command, core, services);
    case "insert":
      return runInsert(command, core, services);
    case "feed":
      return runFeed(command, core, services);
  }
}

/**
 * A binding of the person's (`model/keybindings.ts`): its keys fed, its
 * commands run by DevHub (`ExecutorServices.commands`), each part after the one
 * before is done; a command waits as a choice of the person's does (no
 * deadline: a command of theirs may ask them something).
 */
function runFeed(
  command: Extract<Command, { kind: "feed" }>,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  const run = new Run(core, services, { command });
  feedParts(run, command.parts, services);
  finish(run, core);
  return { failed: run.failed };
}

function feedParts(
  ctx: ChangeContext,
  parts: readonly FeedPart[],
  services: ExecutorServices,
): void {
  for (const [index, part] of parts.entries()) {
    if (part.kind === "keys") {
      if (!ctx.feedKeys(part.keys, { noremap: part.noremap })) {
        ctx.fail();
        return;
      }
      continue;
    }
    const commands = services.commands;
    if (commands === undefined) {
      ctx.error(
        `E: ${part.command} は DevHub のコマンドです。ここでは実行できません`,
      );
      return;
    }
    const rest = parts.slice(index + 1);
    ctx.awaitResult(
      commands.run(part.command, part.args),
      (next) => {
        feedParts(next, rest, services);
      },
      { deadlineMs: "person", ignoreChanges: true },
    );
    return;
  }
}
