import {
  type EditorFailure,
  type ErrorCode,
  type EditorError,
  uncoded,
} from "../../model/vimErrors";
import type { UnsavedLoss } from "../session/model";
import type { ShellOutcome } from "../../model/shellRequest";
import type { TextBuffer } from "./buffer";
import type { ModeEvent } from "./modes";
import { type BoundTo, type Command, type FeedPart } from "./parser";
import type {
  HookEvent,
  InsertOptions,
  CommandQuestion,
  ChangeContext,
  InsertContext,
} from "./context";
import type { ChangeRecord, InsertLogItem } from "./repeat";
import type { PendingAnswer, WaitedFor } from "./pending";
import type {
  BufferId,
  CursorPlaces,
  CursorSet,
  Key,
  Mode,
  TextEdit,
} from "./types";
import type { WindowView } from "./view";
import type { Engine } from "./engine";
import { type Amount } from "./types";

/** A refused command and what follows it on its line. */
export interface CommandAgain {
  /** As typed. */
  readonly line: string;
  /** With its `!`: it goes on, and drops the changes. */
  readonly forced: string;
}

export interface EngineMessage {
  readonly text: string;
  readonly error: boolean;
  readonly code?: ErrorCode;
  /** An error that is this buffer's unsaved changes (`Step.unsaved`): the page asks. */
  readonly unsaved?: UnsavedLoss;
  /** With `unsaved`: how the command is given again; none for a key's. */
  readonly again?: CommandAgain;
  /** A command's output, named by the command (`CommandContext.output`). */
  readonly output?: string;
}

/** Whether `message` is an error: Vim says some failures as plain messages (`E385` with 'nowrapscan'), and a coded one is an error all the same. */
export function saysError(message: EngineMessage): boolean {
  return message.error || message.code !== undefined;
}

export const errorOf = ({ code, text }: EngineMessage): EditorError => ({
  ...(code === undefined ? {} : { code }),
  words: text,
});

export const errorMessage = ({ code, words }: EditorError): EngineMessage => ({
  text: words,
  ...(code === undefined ? {} : { code }),
  error: true,
});

/** How a command went: `failed` is Vim's beep (a macro stops, no `.` record). */
export interface Outcome {
  readonly failed: boolean;
  readonly repeatable?: boolean;
  /** What `.` repeats, when not the command itself (a visual operator: the amount of text). */
  readonly record?: Command;
}

export interface FeedOptions {
  readonly oneUndoStep?: boolean;
  readonly noremap?: boolean;
}

/** The state the executor works on. Only the executor (`execute.ts`, `run.ts`) and the engine use it. */
export interface EngineCore
  extends Pick<
      InsertContext,
      | "oneNormalCommand"
      | "logAs"
      | "restartInsert"
      | "insert"
      | "breakUndo"
      | "lastInserted"
    >,
    Pick<
      ChangeContext,
      "recording" | "startRecording" | "stopRecording" | "oneUndoStep"
    > {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  readonly mode: Mode;
  /** The insert or replace mode the command running goes back to (`i_CTRL-O`), if it does. */
  readonly returnsTo: Mode | undefined;
  readonly cursors: CursorSet;
  /**
   * Change the mode, then clamp the cursors by its caret rule. `operated`:
   * what the visual operator that changes it acted on (the mode hook hears it).
   */
  setMode(event: ModeEvent, operated?: Amount): void;
  /** The cursors through a change another engine made on the buffer (`EditorHub.changed`), not drawn. */
  carryCursors(edits: readonly TextEdit[]): void;
  showCursors(): void;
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
   * Where the command leaves the cursor is a place it opened (a definition):
   * `WindowView.reveal`'s `"place"`.
   */
  arrive(): void;
  setMessage(message: EngineMessage | undefined): void;
  /**
   * Insert or replace mode has begun (the command's change is applied). The
   * view's cursors are the engine's after each `beforeEach`.
   */
  beginInsert(
    options: InsertOptions,
    beforeEach: ((repetition: number) => void) | undefined,
  ): void;
  /** Close the undo step (none while `feedKeys` keeps one step). */
  undoStop(): void;
  /**
   * Undoing `f`'s first change puts back `cursors` (`docs/editor.md` "Undo,
   * change grouping and `.`").
   */
  stepFrom<T>(cursors: CursorSet, f: () => T): T;
  /** How many steps there were. */
  undo(count: number): number;
  /** How many steps there were. */
  redo(count: number): number;
  repeatLast(count: number | undefined): Outcome;
  feedKeys(keys: readonly Key[], options?: FeedOptions): Outcome;
  /**
   * `:action:<id>`, after `count` when one is given (`docs/editor.md` "Actions
   * on the command line").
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
   * A command waits for `pending` (`ChangeContext.awaitResult`). Besides its
   * deadlines, `"none"`: DevHub's own answer, which comes or fails by itself,
   * so no deadline drops what was typed, but its busy status says it is late.
   * `resume` says whether it went well. The caller refuses an ex line's middle;
   * throws when a command waits already (`suspended`).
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
   * A command asks for one key, as `ChangeContext.ask` says; `answer` says
   * whether it went well.
   */
  suspendForKey(
    question: CommandQuestion,
    answer: (key: Key) => boolean,
  ): boolean;
  readonly question: CommandQuestion | undefined;
  /** Take the question back unanswered (a line it cannot wait in). */
  withdrawQuestion(): void;
  option(name: string): unknown;
  emit(event: HookEvent): void;
  /** Keys are fed or `.` replays. */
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
export type KeyHandoff = EngineCore | EditorFailure | undefined;

export const takesNoKeys = (
  there: object | undefined,
): there is EditorFailure => there !== undefined && "error" in there;

export type Executor = (command: Command, core: EngineCore) => Outcome;

export class EngineShared {
  lastChange: ChangeRecord | undefined;
  lastInserted: string | undefined;
  macro: { readonly register: string; readonly keys: Key[] } | undefined;
  readonly absentSaid = new Set<string>();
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
   * What becomes of the keys typed meanwhile and of the undo step
   * (`docs/language-servers.md` "Async results").
   */
  readonly kind: "shell" | "result";
  /** Who answers and what is asked (a result's), for the status bar. */
  readonly about: WaitedFor | undefined;
  /** Stop the work (CTRL-C, the deadline, a withdrawal). */
  readonly cancel: () => void;
  /** The error when the buffer's text moved meanwhile. */
  readonly stale: EditorError;
  readonly ignoreChanges: boolean;
  /** The buffer's version once the command that waits has ended: the answer is for that text. */
  version: number | undefined;
  /** It has lasted `EngineClock.waitAfterMs`: the status bar shows it. */
  busy: boolean;
  readonly timers: (() => void)[];
  /** What `.` repeats once it went well (the waiting command, when repeatable). */
  record: ChangeRecord | undefined;
  /**
   * Keys fed after the waiting command (a macro's rest, `2@a`'s second), given
   * after the answer.
   */
  readonly rest: FedRun[];
}

export type FedRun = Omit<Extract<FeedPart, { kind: "keys" }>, "kind">;

export interface WaitingFor extends WaitedFor {
  readonly busy: boolean;
}

export const CANNOT_WAIT = uncoded(
  "ここでは答えを待つコマンドを実行できません",
);
