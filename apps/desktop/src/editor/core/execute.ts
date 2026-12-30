/**
 * The registries' executor: a resolved `Command` run through its entry
 * (`docs/editor.md` "The registries", "Multiple cursors").
 */

import { uncoded } from "../../model/vimErrors";
import { UNRESOLVED } from "./change";
import type { ChangeContext, MotionResult } from "./context";
import { clampPos, movedTo } from "./cursors";
import type { EngineCore, Outcome } from "./engineCore";
import { DEADLINE_MS, type JumpLocation, type PendingAnswer } from "./pending";
import type { Command, FeedPart } from "./parser";
import type { MotionEntry } from "./registry";
import { lastCovered, mergeTargets, startOf } from "./targets";
import {
  alone,
  primaryOf,
  isTyping,
  comparePos,
  isVisual,
  posEquals,
  rangeEnd,
  type BufferId,
  type Cursor,
  type Pos,
  type WantX,
} from "./types";
import { jumpToBuffer } from "../session/buffers";
import type { ExecutorServices } from "./services";
import { Run, finish, emitJump, resolveWantX, jumpTo } from "./run";
import {
  normaliseResult,
  isAbsolute,
  targetsOf,
  hasJumped,
  leavesBuffer,
  cursorsMoved,
} from "./commandTargets";
import { amountOf } from "./amount";

function runMotion(
  command: Extract<Command, { kind: "motion" }>,
  core: EngineCore,
  services: ExecutorServices,
): Outcome {
  const entry = services.registry.motion(command.id);
  const run = new Run(core, services, { command });
  const count = command.count ?? 1;
  const set = core.cursors;
  const absolute = isAbsolute(entry, command.count);
  const moved: (Cursor | undefined)[] = set.cursors.map(() => undefined);
  const deferred = new Map<number, PendingAnswer<JumpLocation>>();
  let succeeded = false;
  for (const i of cursorsMoved(entry, command.count, set)) {
    const cursor = set.cursors[i];
    const raw = entry.run(run, cursor, count);
    if (raw === undefined) continue;
    const result = normaliseResult(raw);
    if (result.defer !== undefined) {
      deferred.set(i, result.defer);
      continue;
    }
    if (leavesBuffer(result, core)) {
      return jumpToOtherBuffer(entry, result, run);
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
    moved[i] = { ...movedTo(cursor, head, core.mode), wantX };
  }
  if (deferred.size > 0) return deferMotion(entry, deferred, run);
  if (run.failed || moved.every((m) => m === undefined))
    return { failed: true };
  const primary = primaryOf(set);
  const newPrimary = moved[set.primary];
  if (
    hasJumped(entry, run) &&
    newPrimary &&
    !posEquals(newPrimary.head, primary.head)
  ) {
    emitJump(core, primary.head);
  }
  if (absolute) {
    core.setCursors(alone(moved[set.primary] as Cursor));
  } else {
    core.setCursors({
      cursors: set.cursors.map((c, i) => moved[i] ?? c),
      primary: set.primary,
    });
  }
  if (newPrimary) entry.landed?.(run, newPrimary.head);
  return { failed: !succeeded };
}

function jumpToOtherBuffer(
  entry: MotionEntry,
  result: MotionResult,
  run: Run,
): Outcome {
  const { core } = run;
  const buffer = result.buffer as BufferId;
  if (!isAbsolute(entry, run.count) || isVisual(core.mode)) {
    throw new Error(
      `execute: motion ${entry.id} went to another buffer, but it is not absolute or this is visual mode`,
    );
  }
  if (run.failed) return { failed: true };
  if (hasJumped(entry, run)) emitJump(core, primaryOf(core.cursors).head);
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

function deferMotion(
  entry: MotionEntry,
  deferred: ReadonlyMap<number, PendingAnswer<JumpLocation>>,
  run: Run,
): Outcome {
  const { core } = run;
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
    const backward =
      entry.keepsDirection === true &&
      comparePos(cursor.head, cursor.anchor) < 0;
    const first = startOf(range);
    let last: Pos;
    if (range.type === "line") {
      linewise = true;
      last = { lineNumber: range.lines.end, column: 1 };
    } else {
      last = lastCovered(core.buffer, first, rangeEnd(range.range));
    }
    return {
      anchor: backward ? last : first,
      head: backward ? first : last,
      wantX: UNRESOLVED as WantX,
    };
  });
  if (run.failed || cursors.every((c) => c === undefined))
    return { failed: true };
  // A linewise object makes the mode linewise, from a block too; a charwise
  // one makes a linewise mode charwise (`Viw`), and keeps a block.
  if (linewise && core.mode !== "visualLine") core.setMode("visualLine");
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
  // Before the operator changes the text it is measured on.
  const operated =
    command.target.kind === "selection" && isVisual(core.mode)
      ? amountOf(
          core.buffer,
          primaryOf(core.cursors),
          core.mode,
          core.buffer.getOptions().tabSize,
        )
      : undefined;
  run.operated = operated;
  const targets = mergeTargets(targetsOf(command, run));
  const unwritable =
    entry.stores === true &&
    command.register !== undefined &&
    !services.registers.isWritable(command.register);
  if (targets.length === 0 || run.failed || unwritable) {
    if (isVisual(core.mode)) core.setMode("done", operated);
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

  finish(run);
  return {
    failed: run.failed,
    repeatable: entry.repeatable ?? true,
    // As `.` repeats it: on the amount the primary selection covered.
    record: operated && { ...command, target: { kind: "amount", ...operated } },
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
  finish(run);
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
    core.takeInsertCursors();
  }
  finish(run);
  return { failed: run.failed };
}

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
  finish(run);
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
        uncoded(
          `${part.command} は DevHub のコマンドです。ここでは実行できません`,
        ),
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
