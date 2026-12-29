/**
 * The engine as what it runs sees it (`EngineCore`): the state a command's
 * context works on (`run.ts`), and what the engines of one editor share
 * (`EngineShared`: `.`, `".`, the macro, the command waiting for an answer).
 */

import { vimErrorCode } from "../../model/vimErrors";
import type { UnsavedLoss } from "../session/model";
import type { ShellOutcome } from "../../model/shellRequest";
import type { TextBuffer } from "./buffer";
import type { ModeEvent } from "./modes";
import { type BoundTo, type Command } from "./parser";
import type {
  HookEvent,
  InsertOptions,
  CommandQuestion,
  BreaksUndo,
} from "./context";
import type { ChangeRecord, InsertLogItem } from "./repeat";
import type { PendingAnswer } from "./pending";
import type { BufferId, CursorPlaces, CursorSet, Key, Mode } from "./types";
import type { InsertPrimitives, WindowView } from "./view";
import type { Engine } from "./engine";

/** A refused command and what follows it on its line. */
export interface CommandAgain {
  /** As typed. */
  readonly line: string;
  /** With its `!`: it goes on, and drops the changes. */
  readonly forced: string;
}

export interface EngineMessage {
  /** The plain text, as Vim prints it (a listing's or an output's too). */
  readonly text: string;
  /** An error (`E…`), drawn in the error colour. */
  readonly error: boolean;
  /** An error that is this buffer's unsaved changes (`Step.unsaved`): the page asks. */
  readonly unsaved?: UnsavedLoss;
  /** With `unsaved`: how the command is given again; none for a key's. */
  readonly again?: CommandAgain;
  /**
   * A command's output (`:ls`, `:reg`, `:!`, `:lsp info`, `--help`), named
   * by the command (`:ls`): more than one line is the page's output buffer
   * of that name (`page/output.ts`), one line the message line.
   */
  readonly output?: string;
}

/** Whether `message` is an error: Vim says some failures as plain messages (`E385` with 'nowrapscan'), and a coded one is an error all the same. */
export function saysError(message: EngineMessage): boolean {
  return message.error || vimErrorCode(message.text) !== undefined;
}

/** How a command went: `failed` is Vim's beep (a macro stops, no `.` record). */
export interface Outcome {
  readonly failed: boolean;
  /** `.` repeats it (its entry says so). */
  readonly repeatable?: boolean;
  /** What `.` repeats, when not the command itself (a visual operator: the amount of text). */
  readonly record?: Command;
}

/** How fed keys are taken (`EngineCore.feedKeys`). */
export interface FeedOptions {
  /** Everything they change is one undo step. */
  readonly oneUndoStep?: boolean;
  /**
   * They are looked up in DevHub's defaults alone, not through the
   * person's bindings (Vim's `noremap`: what a binding of theirs feeds).
   */
  readonly noremap?: boolean;
}

/** The state the executor works on. Only the executor (`execute.ts`, `run.ts`) and the engine use it. */
export interface EngineCore {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  readonly mode: Mode;
  /** The insert or replace mode the command running goes back to (`i_CTRL-O`), if it does. */
  readonly returnsTo: Mode | undefined;
  readonly cursors: CursorSet;
  /**
   * Change the mode, then clamp the cursors by its caret rule. `operator`:
   * the operator whose command changes it (the mode hook hears it).
   */
  setMode(event: ModeEvent, operator?: string): void;
  /** Set the cursors (clamped by the mode's caret rule, normalised). */
  setCursors(set: CursorSet): void;
  /**
   * Places with curswant set again from where they are (after an undo, a
   * click): measured when a command first needs it (`UNRESOLVED` until
   * then), as Vim's `w_set_curswant`.
   */
  placesToSet(places: CursorPlaces): CursorSet;
  /** Set the cursors where insert mode's primitives (Monaco's own cursors) left them. */
  takeInsertCursors(): void;
  /**
   * Where the command leaves the cursor is a place it opened (a
   * definition): shown with lines around it (`WindowView.reveal`,
   * `"place"`), not by the least scroll.
   */
  arrive(): void;
  setMessage(message: EngineMessage | undefined): void;
  /** The register a macro is being recorded into (`q`), or `undefined`. */
  readonly recording: string | undefined;
  /** Record every key typed from now on (`qa`). */
  startRecording(register: string): void;
  /** Stop recording: the keys typed since, without those of the command that stops it. */
  stopRecording(): readonly Key[];
  /**
   * Insert or replace mode has begun (the command's change is applied): its
   * session logs what is typed until `<Esc>`, which types it `count`−1
   * times more; `beforeEach` runs now (`0`) and before each repetition
   * (`1`, `2`, …). The view's cursors are the engine's after each.
   */
  beginInsert(
    options: InsertOptions,
    beforeEach: ((repetition: number) => void) | undefined,
  ): void;
  /** `i_CTRL-O`: normal mode for the next command, then back to insert mode; `then` is fed there at once. */
  oneNormalCommand(then?: readonly Key[]): void;
  /** The running command's keys go into the insert log as `items` (`InsertContext.logAs`). */
  logAs(items: readonly InsertLogItem[]): void;
  /** The insert starts again after this command (`InsertContext.restartInsert`). */
  restartInsert(): void;
  /** Monaco's typing at every cursor, with its typing stops where the person types (`WindowView.insert`, `insertFed`). */
  readonly insert: InsertPrimitives;
  /** The insert's undo step ends here, or does not (`InsertContext.breakUndo`). */
  breakUndo(by: BreaksUndo): void;
  /** Close the undo step (none while `feedKeys` keeps one step). */
  undoStop(): void;
  /** Everything `f` changes is one undo step (an ex line); nested, the outermost one. */
  /** What `f` changes, one undo step: undoing it puts back the cursors as they are now. */
  oneUndoStep<T>(f: () => T): T;
  /**
   * `f`'s first change is not made from where its command started (`:g`
   * goes to its first line, `o` opens its line from the line's end): undoing
   * it puts back `cursors`.
   */
  stepFrom<T>(cursors: CursorSet, f: () => T): T;
  /** Undo `count` steps; how many there were. The cursors go where each started. */
  undo(count: number): number;
  /** Redo `count` steps; how many there were. */
  redo(count: number): number;
  /** `.`: the last change again, at every cursor, with `count` in place of its own. */
  repeatLast(count: number | undefined): Outcome;
  /** Keys as if typed (a macro, `:normal`); stops at the first command that fails. */
  feedKeys(keys: readonly Key[], options?: FeedOptions): Outcome;
  /**
   * An action run by its name (`:action:<id>`) in this mode, as if its key
   * were typed, after `count` when one is given: it runs now, or waits for
   * its characters or its line.
   */
  pressAction(binding: BoundTo, count: number | undefined): Outcome;
  /**
   * An ex command waits for the shell (`ExShell.run`): `start` begins the
   * work and is given `done`, to call once, later, with the answer; it
   * returns what stops it. `resume` then runs, in one undo step, and says
   * whether the command went well. False, and nothing waits, when keys are
   * fed or `.` replays: they cannot wait for an answer.
   */
  suspendForShell(
    start: (done: (outcome: ShellOutcome) => void) => { cancel(): void },
    resume: (outcome: ShellOutcome) => boolean,
  ): boolean;
  /**
   * A command waits for `pending` (`ChangeContext.awaitResult`): keys typed
   * meanwhile are held, `<C-c>` cancels, `deadlineMs` fails it (`"person"`:
   * a choice only the person makes, so no deadline and no busy status;
   * `"none"`: DevHub's own answer, which comes or fails by itself, so no
   * deadline drops what was typed, but its busy status says it is late;
   * `ignoreChanges`: the answer does not depend on the text, so the buffer
   * changing meanwhile does not fail it). `resume`
   * then runs with the answer, in the waiting command's undo step, and says
   * whether it went well; fed keys after the command go on after it. Fed
   * keys and `.` may wait; the caller refuses an ex line's middle. Throws
   * when a command waits already (`suspended`).
   */
  suspendForResult<T>(
    pending: PendingAnswer<T>,
    deadlineMs: number | "person" | "none",
    resume: (value: T) => boolean,
    ignoreChanges?: boolean,
  ): void;
  /** A command waits for an answer (`suspendForShell`, `suspendForResult`), in any of the editor's engines. */
  readonly suspended: boolean;
  /** Stop the wait just begun and drop what it held (a line it cannot wait in). */
  withdrawWait(): void;
  /**
   * Take the next input typed while a command waited, as if typed now: the
   * waiting engine gives them, each to the current window's engine.
   */
  takeHeld(): void;
  /**
   * A command asks for one key (`ChangeContext.ask`, `:s///c`): `question`
   * is shown until one of its answers is typed (other keys are dropped);
   * `answer` then runs and says whether it went well. It may ask again.
   * The command and every answer to its questions are one undo step. False,
   * and nothing asks, when keys are fed or `.` replays.
   */
  suspendForKey(
    question: CommandQuestion,
    answer: (key: Key) => boolean,
  ): boolean;
  /** The question asked, while one waits for its key. */
  readonly question: CommandQuestion | undefined;
  /** Take the question back unanswered (a line it cannot wait in). */
  withdrawQuestion(): void;
  /** What the last insert typed (`".`), or `undefined` before any. */
  readonly lastInserted: string | undefined;
  /** An option's value (`registry.ts` defines them). */
  option(name: string): unknown;
  /** Tell the hooks (`defineHook`): a jump, a change of mode. */
  emit(event: HookEvent): void;
  /** Keys are fed or `.` replays: nothing may wait for an answer (`suspendForKey`). */
  readonly fed: boolean;
  /**
   * Run `f` here as the rest of what `from` was running (an ex line's next
   * command after a window change): fed in this engine too when it was fed
   * there.
   */
  continueFrom<T>(from: EngineCore, f: () => T): T;
}

/**
 * Where keys fed after a window change go (`EngineOptions.elsewhere`): the
 * new current window's engine; `error` when they cannot go on (its file is
 * still being read); `undefined` while this engine's window is current.
 */
export type KeyHandoff = EngineCore | { readonly error: string } | undefined;

/** Whether the new current window takes no keys now: why. */
export const takesNoKeys = (
  there: object | undefined,
): there is { readonly error: string } =>
  there !== undefined && "error" in there;

export type Executor = (command: Command, core: EngineCore) => Outcome;

/**
 * What the engines of one editor share (`EngineOptions.shared`), as Vim has
 * one of each: `.`'s last change, what the last insert typed (`".`), and
 * the macro being recorded (`q`). A change made in one window is repeated
 * by `.` in another; a recording goes on across a window change.
 */
export class EngineShared {
  lastChange: ChangeRecord | undefined;
  lastInserted: string | undefined;
  macro: { readonly register: string; readonly keys: Key[] } | undefined;
  /** What was said of Neovim's keys DevHub does not have (`absentKeys.ts`): each once. */
  readonly absentSaid = new Set<string>();
  /** The command waiting for an answer, in whichever engine (one at a time, as the page has one keyboard). */
  wait: CommandWait | undefined;
  /** The inputs typed while it waits for a result, in order (`CommandWait.kind` `"result"`). */
  held: InsertLogItem[] = [];
  /** The cursors `stepFrom` kept, by the buffer and its version before the step. */
  private readonly steps = new Map<BufferId, Map<number, CursorPlaces>>();

  stepsFrom(buffer: BufferId): Map<number, CursorPlaces> {
    let of = this.steps.get(buffer);
    if (!of) this.steps.set(buffer, (of = new Map()));
    return of;
  }
}

/** A command waiting for an answer (`suspendForShell`, `suspendForResult`). */
export interface CommandWait {
  readonly engine: Engine;
  /**
   * `"shell"`: typed keys are dropped (Vim reads none before the command
   * ends) and the answer is an undo step of its own. `"result"`: they are
   * held, and the answer joins the waiting command's undo step.
   */
  readonly kind: "shell" | "result";
  /** Who answers and what is asked (a result's), for the status bar. */
  readonly about:
    | { readonly server: string; readonly what: string }
    | undefined;
  /** Stop the work (CTRL-C, the deadline, a withdrawal). */
  readonly cancel: () => void;
  /** The error when the buffer's text moved meanwhile. */
  readonly stale: string;
  /** The answer is not for a text: it is taken whatever the buffer did meanwhile. */
  readonly ignoreChanges: boolean;
  /** The buffer's version once the command that waits has ended: the answer is for that text. */
  version: number | undefined;
  /** It has lasted `EngineClock.waitAfterMs`: the status bar shows it. */
  busy: boolean;
  /** Stop its timers (the deadline, the busy status). */
  readonly timers: (() => void)[];
  /** What `.` repeats once it went well (the waiting command, when repeatable). */
  record: ChangeRecord | undefined;
  /**
   * Keys fed after the waiting command (a macro's rest, `2@a`'s second),
   * given after the answer, each run as it was fed: with the person's
   * bindings, or without them (`noremap`, a `keys` binding's).
   */
  readonly rest: FedRun[];
}

/** Keys fed together, and whether the person's bindings are looked up for them. */
export interface FedRun {
  readonly keys: readonly Key[];
  readonly noremap: boolean;
}

/** What `Engine.waitingFor` says: the wait the status bar shows. */
export interface WaitingFor {
  readonly server: string;
  readonly what: string;
  /** It has lasted `EngineClock.waitAfterMs`. */
  readonly busy: boolean;
}

/** Why a command cannot wait where it is (an ex line's middle, `:g`, `:normal`, a second wait). */
export const CANNOT_WAIT = "E: ここでは言語サーバーを待てません";
