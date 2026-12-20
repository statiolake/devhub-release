/**
 * The engine loop (`docs/editor.md` "Modes", "Keys and the pending-key
 * parser"): keys in, through the parser, to commands; the mode; `<Esc>`;
 * and what is left when a command throws.
 *
 * - `handleKey(key)`: one key in Vim notation (`keys.ts`, canonical).
 * - `handleCommit(text)`: an IME commit. In insert and replace mode Monaco
 *   has typed it already, and the mode's `<Commit>` entry runs after it
 *   (`keys.ts` COMMIT_KEY: replace mode's overwrites); outside them it is
 *   only ever a character argument (`f` then `あ`), and otherwise dropped,
 *   cancelling what was pending.
 * - `handleViewCursors(places)`: cursors the view reports (a click, a drag,
 *   an Alt+click). They are clamped by the caret rule; a selection made in
 *   normal mode enters visual mode, a click in visual mode leaves it.
 * - `<Esc>` (and `<C-[>`, `<C-c>`) cancels one thing at a time: a pending
 *   command, then insert or replace mode, then the visual mode, then the
 *   extra cursors. Pressed again it does nothing.
 *
 * A command may wait for an answer (`ExShell.run`, `ChangeContext.awaitResult`,
 * `docs/editor-extensions.md` "Async results"): one `Wait` at a time,
 * editor-wide (`EngineShared.wait`). Keys typed meanwhile are dropped (the
 * shell) or held and given after the answer (a result); `<C-c>` cancels;
 * fed keys after the waiting command (a macro's rest) are kept and go on
 * after it, ahead of the held ones.
 *
 * A command that throws leaves the engine in normal mode with nothing
 * pending and the undo group closed, and the error goes on up (the page
 * reports it; a test fails), after it is shown as the message: it is a bug,
 * never something to swallow.
 *
 * What a command does is the executor's (`execute.ts`), which the registries
 * drive; the engine owns the state it runs against (`EngineCore`).
 */

import type { TextBuffer } from "./buffer";
import { UNRESOLVED } from "./change";
import { clamp, isVisual, normalise } from "./cursors";
import { CHAR_KEY, COMMIT_KEY } from "./keys";
import { keymapMode, transition, type ModeEvent } from "./modes";
import type { Binding, Command, Keymap, LineKind, ParserState } from "./parser";
import {
  awaitedLine,
  awaitsChar,
  commit,
  INITIAL,
  isPending,
  pressAction,
  step,
  submitLine,
} from "./parser";
import { graphemes, nextGrapheme, previousGrapheme } from "./text";
import {
  cmdlineKey,
  openCmdline,
  type CmdlineEnv,
  type CmdlineState,
} from "./cmdline";
import { lineStart } from "./ex/parse";
import type {
  HookEvent,
  InsertOptions,
  Question,
  ShellOutcome,
} from "./context";
import {
  insertedText,
  withCount,
  type ChangeRecord,
  type InsertLogItem,
} from "./repeat";
import { BUSY_AFTER_MS, NO_CLOCK, type Clock, type Pending } from "./pending";
import type { CursorPlaces, CursorSet, Key, Mode } from "./types";
import type { WindowView } from "./view";

/** How deep fed keys may feed keys (a macro running itself): Vim's 'maxmapdepth'. */
const MAX_FEED_DEPTH = 1000;

/** The keys that are `<Esc>` to the engine, in every mode. */
export const ESCAPE_KEYS: readonly Key[] = ["<Esc>", "<C-[>", "<C-c>"];

export interface Message {
  /** The plain text, as Vim prints it (a listing's or an output's too). */
  readonly text: string;
  /** An error (`E…`), drawn in the error colour. */
  readonly error: boolean;
  /**
   * A command's output (`:ls`, `:reg`, `:!`, `:lsp info`, `--help`), named
   * by the command (`:ls`): more than one line is the page's output buffer
   * of that name (`page/output.ts`), one line the message line.
   */
  readonly output?: string;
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

/** The state the executor works on. Only the executor (`execute.ts`) and the engine use it. */
export interface EngineCore {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  readonly mode: Mode;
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
  setMessage(message: Message | undefined): void;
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
  /** Close the undo step (none while `feedKeys` keeps one step). */
  undoStop(): void;
  /** Everything `f` changes is one undo step (an ex line); nested, the outermost one. */
  oneUndoStep<T>(f: () => T): T;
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
  pressAction(
    binding: Extract<Binding, { kind: "action" }>,
    count: number | undefined,
  ): Outcome;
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
    pending: Pending<T>,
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
  suspendForKey(question: Question, answer: (key: Key) => boolean): boolean;
  /** The question asked, while one waits for its key. */
  readonly question: Question | undefined;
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
export type Handoff = EngineCore | { readonly error: string } | undefined;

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
  /** The command waiting for an answer, in whichever engine (one at a time, as the page has one keyboard). */
  wait: Wait | undefined;
  /** The inputs typed while it waits for a result, in order (`Wait.kind` `"result"`). */
  held: InsertLogItem[] = [];
}

/** A command waiting for an answer (`suspendForShell`, `suspendForResult`). */
export interface Wait {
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
  /** It has lasted `BUSY_AFTER_MS`: the status bar shows it. */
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
interface FedRun {
  readonly keys: readonly Key[];
  readonly noremap: boolean;
}

/** What `Engine.waitingFor` says: the wait the status bar shows. */
export interface WaitingFor {
  readonly server: string;
  readonly what: string;
  /** It has lasted `BUSY_AFTER_MS`. */
  readonly busy: boolean;
}

/** Why a command cannot wait where it is (an ex line's middle, `:g`, `:normal`, a second wait). */
export const CANNOT_WAIT = "E: ここでは言語サーバーを待てません";

export interface EngineOptions {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  readonly keymap: Keymap;
  readonly execute: Executor;
  /** The cursors to start with (default: one at 1:1). */
  readonly cursors?: CursorPlaces;
  /** The mode to start in; insert or replace starts an insert there, as `:startinsert` does. */
  readonly mode?: Mode;
  /** An option's value; default: none is known (every lookup is `undefined`). */
  readonly option?: (name: string) => unknown;
  /** Whether the window's completion menu shows (the `completion` keys are looked up first); default: never. */
  readonly menuShown?: () => boolean;
  /** Hears jumps and mode changes (`createEngine` gives them to the hooks). */
  readonly listener?: (event: HookEvent) => void;
  /** What a command line typed by fed keys reads (`:normal :<C-r>a`); default: nothing. */
  readonly cmdlineEnv?: CmdlineEnv;
  /** What this engine shares with the editor's others; default: its own. */
  readonly shared?: EngineShared;
  /**
   * The engine fed keys go to after a command changed the current window
   * (`<C-w>j` in a macro, `:normal`): asked between whole commands.
   * Default: they stay here.
   */
  readonly elsewhere?: () => Handoff;
  /** The deadlines' and the busy status's timers (`pending.ts`); default: none fires. */
  readonly clock?: Clock;
  /**
   * How an answer, a deadline or the busy status that comes later enters
   * the engine (the page: as one of its engine calls, so what follows a
   * command follows it); default: at once.
   */
  readonly wake?: (f: () => void) => void;
}

export class Engine implements EngineCore {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  private readonly keymap: Keymap;
  private readonly execute: Executor;
  private readonly optionOf: (name: string) => unknown;
  private readonly menuShown: () => boolean;
  private readonly listener: (event: HookEvent) => void;
  private readonly cmdlineEnv: CmdlineEnv;
  private mode_: Mode;
  private cursorSet: CursorSet;
  private parser: ParserState = INITIAL;
  private messageNow: Message | undefined;
  private failedNow = false;
  /** The insert or replace mode session, while one is on. */
  private session:
    | {
        options: InsertOptions;
        readonly beforeEach: ((repetition: number) => void) | undefined;
        log: InsertLogItem[];
        command?: Command;
        /** A cursor key started it again (`restartInsert`): nothing typed since keeps the last change. */
        restarted?: boolean;
      }
    | undefined;
  private readonly shared: EngineShared;
  private readonly elsewhere: () => Handoff;
  /** `.` is replaying: nothing is logged or recorded as the last change. */
  private replaying = false;
  /** Keys are fed (`feedKeys`), not typed: a macro does not record them. */
  private feeding = 0;
  /** The keys being fed are looked up in DevHub's defaults alone (`FeedOptions.noremap`). */
  private noremapNow = false;
  private noUndoStops = 0;
  /** `i_CTRL-O`: the insert or replace mode its one command returns to. */
  private oneCommand: Mode | undefined;
  private oneCommandAsked = false;
  /** The running command asked for the insert to start again (`restartInsert`). */
  private restartAsked = false;
  /** What the running command's keys are logged as instead (`logAs`). */
  private loggedAs: readonly InsertLogItem[] | undefined;
  /** What the input being handled typed in insert mode, for `inputDone` (`HookEvent`). */
  private typedNow: string | undefined;
  /** Keys fed at once in `i_CTRL-O`'s normal mode (`oneNormalCommand`'s `then`). */
  private oneCommandThen: readonly Key[] = [];
  /** The operator changing the mode now (`setMode`), for the mode hook. */
  private modeOperator: string | undefined;
  /** Per cursor, at `i_CTRL-O`: its line when it was at the line's end. */
  private oneCommandAtEol: readonly (number | undefined)[] = [];
  /** The keys of the command being run (`stopRecording` leaves them out). */
  private runningKeys: readonly Key[] = [];
  /**
   * The keys of the line being run after its start (what was typed and
   * `<CR>`): its own too, so an action it names that stops a recording
   * (`:action:macroRecord`) leaves the whole line out.
   */
  private runningLine = 0;
  private readonly clock: Clock;
  private readonly wake: (f: () => void) => void;
  /** The command line typed by held keys so far (`takeHeld`): the page's line starts with it. */
  private heldLine: CmdlineState | undefined;
  /** How many held keys typed `heldLine` (its `<CR>` included at its submit): its `runningLine`. */
  private heldLineKeys = 0;
  /** A command's question waiting for its key (`suspendForKey`). */
  private asked:
    | {
        readonly question: Question;
        readonly answer: (key: Key) => boolean;
        /** The buffer's version once the command that asked has ended: the answer is for that text. */
        version: number | undefined;
      }
    | undefined;
  /** The undo step a command that asks or waits for a result holds open until it is done. */
  private holdingUndo = false;

  constructor(options: EngineOptions) {
    this.buffer = options.buffer;
    this.view = options.view;
    this.keymap = options.keymap;
    this.execute = options.execute;
    this.optionOf = options.option ?? (() => undefined);
    this.menuShown = options.menuShown ?? (() => false);
    this.listener = options.listener ?? (() => undefined);
    this.cmdlineEnv = options.cmdlineEnv ?? {
      history: () => [],
      register: () => undefined,
    };
    this.shared = options.shared ?? new EngineShared();
    this.elsewhere = options.elsewhere ?? (() => undefined);
    this.clock = options.clock ?? NO_CLOCK;
    this.wake = options.wake ?? ((f) => f());
    this.mode_ = options.mode ?? "normal";
    const places = options.cursors ?? {
      cursors: [
        {
          head: { lineNumber: 1, column: 1 },
          anchor: { lineNumber: 1, column: 1 },
        },
      ],
      primary: 0,
    };
    this.cursorSet = clamp(this.buffer, this.placesToSet(places), this.modeNow);
    // Begun in insert or replace mode, its insert is there from the start:
    // what is typed is logged, and `<Esc>` ends it, as after `i`.
    if (this.mode_ === "insert" || this.mode_ === "replace")
      this.session = { options: {}, beforeEach: undefined, log: [] };
    this.show();
  }

  /** The mode; a change is heard by the hooks. */
  private get modeNow(): Mode {
    return this.mode_;
  }

  private set modeNow(next: Mode) {
    const from = this.mode_;
    this.mode_ = next;
    const operator = this.modeOperator;
    if (from !== next)
      this.listener(
        operator === undefined
          ? { type: "mode", from, to: next }
          : { type: "mode", from, to: next, operator },
      );
  }

  // ---- what the page and the tests read -------------------------------------

  get mode(): Mode {
    return this.modeNow;
  }

  get cursors(): CursorSet {
    return this.cursorSet;
  }

  /** Whether a command is part typed (`d`, `"a`, `2`, `f`). */
  get pending(): boolean {
    return isPending(this.parser);
  }

  /** The keys of the pending command, for the status line ('showcmd'). */
  get pendingKeys(): readonly Key[] {
    return this.parser.typed;
  }

  /** The command line the engine waits for (`:`, `/`, `?`), or `undefined`. */
  get awaitedLine(): LineKind | undefined {
    return awaitedLine(this.parser);
  }

  /**
   * The text the awaited command line starts with: `'<,'>` for `:` in visual
   * mode, `.,.+{count-1}` for `{count}:` (`ex/parse.ts` `lineStart`).
   */
  get lineStart(): string {
    // Keys typed while a command waited began the line (`takeHeld`).
    if (this.heldLine !== undefined) return this.heldLine.text;
    return this.lineStartOf();
  }

  private lineStartOf(): string {
    const unfinished = this.parser.unfinished;
    if (unfinished?.kind !== "line") return "";
    return lineStart(
      unfinished.line,
      isVisual(this.modeNow),
      unfinished.command.count,
    );
  }

  /** Whether the next key (or IME commit) is a character argument. */
  get awaitsChar(): boolean {
    return awaitsChar(this.parser);
  }

  get message(): Message | undefined {
    return this.messageNow;
  }

  /** Whether the last command failed (at every cursor). */
  get lastFailed(): boolean {
    return this.failedNow;
  }

  // ---- input -----------------------------------------------------------------

  /**
   * Whether a command of this engine waits for an answer: the shell's
   * (input is dropped) or a result's (input is held); CTRL-C cancels.
   */
  get waiting(): boolean {
    return this.shared.wait?.engine === this;
  }

  /** The result this engine's command waits for, for the status bar; `undefined` for none or the shell. */
  get waitingFor(): WaitingFor | undefined {
    const wait = this.shared.wait;
    if (wait?.engine !== this || wait.about === undefined) return undefined;
    return { ...wait.about, busy: wait.busy };
  }

  get suspended(): boolean {
    return this.shared.wait !== undefined;
  }

  /**
   * CTRL-C while a command waits: stop the work; the command ends with
   * "Interrupted", changes nothing more, and what was typed meanwhile is
   * dropped (a shell's was dropped as typed: Vim does not read it before
   * the command ends, and a queue of it would run against text the answer
   * changes).
   */
  interrupt(): void {
    const wait = this.shared.wait;
    if (!wait) throw new Error("engine: interrupt with no command waiting");
    wait.cancel();
    wait.engine.answerWait(wait, () => {
      wait.engine.messageNow = { text: "割込まれました", error: true };
      return false;
    });
  }

  /** This engine goes (its window's editor is disposed): a wait of its own ends unanswered. */
  abandon(): void {
    if (this.shared.wait?.engine === this) this.withdrawWait();
  }

  suspendForShell(
    start: (done: (outcome: ShellOutcome) => void) => { cancel(): void },
    resume: (outcome: ShellOutcome) => boolean,
  ): boolean {
    if (this.fed) return false;
    if (this.shared.wait)
      throw new Error("engine: a command is waiting already");
    let started = false;
    const wait: Wait = {
      engine: this,
      kind: "shell",
      about: undefined,
      cancel: () => {
        job.cancel();
      },
      stale: "E: シェルコマンドの実行中にテキストが変更されました",
      ignoreChanges: false,
      version: undefined,
      busy: false,
      timers: [],
      record: undefined,
      rest: [],
    };
    const job = start((outcome) => {
      if (!started) {
        throw new Error("engine: the shell answered before it had started");
      }
      // After an interrupt the answer of the stopped command comes late: ignored.
      this.answerWait(wait, () => resume(outcome));
    });
    started = true;
    this.shared.wait = wait;
    return true;
  }

  suspendForResult<T>(
    pending: Pending<T>,
    deadlineMs: number | "person" | "none",
    resume: (value: T) => boolean,
    ignoreChanges = false,
  ): void {
    if (this.shared.wait)
      throw new Error("engine: a command is waiting already");
    this.holdUndo();
    const wait: Wait = {
      engine: this,
      kind: "result",
      about: { server: pending.server, what: pending.what },
      cancel: () => {
        pending.cancel();
      },
      stale: `E: ${pending.server} を待つ間にバッファが変更されました`,
      ignoreChanges,
      version: undefined,
      busy: false,
      timers: [],
      record: undefined,
      rest: [],
    };
    this.shared.wait = wait;
    const failing = (text: string) => () => {
      this.messageNow = { text, error: true };
      return false;
    };
    // A late answer (after a cancel, the deadline, a withdrawal) is ignored.
    void pending.settled.then(
      (value) => {
        this.wake(() => {
          this.answerWait(wait, () => resume(value));
        });
      },
      (error: unknown) => {
        const words = error instanceof Error ? error.message : String(error);
        this.wake(() => {
          this.answerWait(wait, failing(`E: ${pending.server}: ${words}`));
        });
      },
    );
    // A person's choice has no deadline and is not a wait to show.
    if (deadlineMs === "person") return;
    wait.timers.push(
      this.clock.after(BUSY_AFTER_MS, () => {
        this.wake(() => {
          if (this.shared.wait === wait) wait.busy = true;
        });
      }),
    );
    if (deadlineMs === "none") return;
    const seconds = deadlineMs / 1000;
    wait.timers.push(
      this.clock.after(deadlineMs, () => {
        this.wake(() => {
          if (this.shared.wait !== wait) return;
          wait.cancel();
          this.answerWait(
            wait,
            failing(
              `E: ${pending.server} が ${pending.what} に ${String(seconds)} 秒以内に応答しませんでした`,
            ),
          );
        });
      }),
    );
  }

  withdrawWait(): void {
    const wait = this.shared.wait;
    if (!wait) return;
    wait.cancel();
    this.endWait(wait);
    this.shared.held = [];
    wait.engine.releaseHold();
  }

  /** The wait is over: its timers stop, and nothing waits. */
  private endWait(wait: Wait): void {
    for (const stop of wait.timers.splice(0)) stop();
    if (this.shared.wait === wait) this.shared.wait = undefined;
  }

  /**
   * The answer (or the failure `go` says): the command goes on, unless the
   * text moved on; then the fed keys after it, then what was typed
   * meanwhile. On a failure both are dropped, and the message says how many
   * typed inputs were.
   */
  private answerWait(wait: Wait, go: () => boolean): void {
    if (this.shared.wait !== wait) return;
    if (wait.engine !== this) {
      wait.engine.answerWait(wait, go);
      return;
    }
    this.endWait(wait);
    this.guard(() => {
      if (!wait.ignoreChanges && this.buffer.getVersionId() !== wait.version) {
        // The text changed meanwhile (a reload): the answer is for the old one.
        this.releaseHold();
        this.messageNow = { text: wait.stale, error: true };
        this.failedNow = true;
        this.dropHeld();
        return;
      }
      this.failedNow = false;
      let ok = false;
      try {
        ok = wait.kind === "shell" ? this.oneUndoStep(go) : go();
      } finally {
        this.releaseHold();
      }
      this.failedNow = !ok;
      if (!ok) {
        this.dropHeld();
        return;
      }
      if (wait.record) this.shared.lastChange = wait.record;
      this.goOn(wait.rest);
    });
  }

  /** After an answer: the fed keys left (they may wait again, keeping the rest), then the held inputs. */
  private goOn(rest: readonly FedRun[]): void {
    for (const run of rest) {
      const there = this.elsewhere();
      if (there !== undefined && "error" in there) {
        this.messageNow = { text: there.error, error: true };
        this.failedNow = true;
        this.dropHeld();
        return;
      }
      // A failure stops the replay, and what was typed goes with it. A run
      // that waits again keeps the runs after it (`feedKeys` while waiting).
      if ((there ?? this).feedKeys(run.keys, { noremap: run.noremap }).failed) {
        this.failedNow = true;
        this.dropHeld();
        return;
      }
    }
    while (this.shared.wait === undefined && this.shared.held.length > 0) {
      // The current window cannot take keys now (its file is being read,
      // after `gd` into it): the page takes the rest (`leftHeld`).
      const there = this.elsewhere();
      if (there !== undefined && "error" in there) return;
      (there ?? this).takeHeld();
    }
  }

  /**
   * The inputs typed while a command waited that no engine could take
   * after it (the current window's file was being read): the page gives
   * them as typed, where F10 holds them until the read is done. Empty
   * while a command waits.
   */
  leftHeld(): readonly InsertLogItem[] {
    if (this.shared.wait !== undefined) return [];
    const left = this.shared.held;
    this.shared.held = [];
    return left;
  }

  /** What was typed while the command waited is dropped, said in the message. */
  private dropHeld(): void {
    const n = this.shared.held.length;
    this.shared.held = [];
    if (n === 0) return;
    const said = `待機中に入力した ${String(n)} ${n === 1 ? "key" : "keys"} を破棄しました`;
    const m = this.messageNow;
    this.messageNow =
      m === undefined
        ? { text: said, error: true }
        : { ...m, text: `${m.text} (${said})` };
  }

  takeHeld(): void {
    const item = this.shared.held.shift();
    if (item === undefined) return;
    if ("commit" in item) {
      this.recordKeys(graphemes(item.commit).map((g) => g.text));
      // Monaco types a commit in insert mode before the engine hears it.
      const inserting = this.modeNow === "insert" || this.modeNow === "replace";
      if (inserting && !this.awaitsChar) this.view.insert.type(item.commit);
      this.processCommit(item.commit);
      return;
    }
    const key = item.key;
    this.recordKeys([key]);
    const kind = this.awaitedLine;
    if (kind === undefined) {
      this.processKey(key);
      return;
    }
    // A command line a held key opened: the page's input is not open yet.
    this.heldLineKeys =
      (this.heldLine === undefined ? 0 : this.heldLineKeys) + 1;
    const result = cmdlineKey(
      this.heldLine ?? openCmdline(kind, this.lineStartOf()),
      key,
      this.cmdlineEnv,
    );
    this.heldLine = result.state;
    if (result.done === "submit") {
      this.heldLine = undefined;
      const submitted = submitLine(this.parser, result.state.text);
      this.parser = submitted.state;
      if (submitted.command) this.runLine(submitted.command, this.heldLineKeys);
    } else if (result.done === "cancel") {
      this.leaveLine();
    }
  }

  /** Hold the undo step open: a command that asks or waits for a result is one step with what follows. */
  private holdUndo(): void {
    if (this.holdingUndo) return;
    this.undoStop();
    this.noUndoStops++;
    this.holdingUndo = true;
  }

  /** The command asks no more and waits for no result: its undo step closes. */
  private releaseHold(): void {
    const wait = this.shared.wait;
    if (this.asked || (wait?.engine === this && wait.kind === "result")) return;
    if (!this.holdingUndo) return;
    this.holdingUndo = false;
    this.noUndoStops--;
    this.undoStop();
  }

  get question(): Question | undefined {
    return this.asked?.question;
  }

  suspendForKey(question: Question, answer: (key: Key) => boolean): boolean {
    if (this.fed) return false;
    if (this.asked) throw new Error("engine: a question is asked already");
    this.holdUndo();
    this.asked = { question, answer, version: undefined };
    return true;
  }

  withdrawQuestion(): void {
    this.asked = undefined;
    this.releaseHold();
  }

  /** A key while a question waits: one of its answers runs, any other is dropped. */
  private answerQuestion(key: Key): void {
    const asked = this.asked;
    if (!asked?.question.answers.some((a) => a.key === key)) return;
    this.asked = undefined;
    this.guard(() => {
      if (this.buffer.getVersionId() !== asked.version) {
        // The text changed meanwhile (a reload): what it asks about moved.
        this.releaseHold();
        this.messageNow = {
          text: "E: 質問の待機中にテキストが変更されました",
          error: true,
        };
        this.failedNow = true;
        return;
      }
      this.messageNow = undefined;
      this.failedNow = false;
      try {
        this.failedNow = !asked.answer(key);
      } finally {
        this.releaseHold();
      }
    });
  }

  handleKey(key: Key): void {
    const wait = this.shared.wait;
    if (wait) {
      if (key === "<C-c>") this.interrupt();
      else if (wait.kind === "result") this.shared.held.push({ key });
      return;
    }
    if (this.asked) {
      this.answerQuestion(key);
      return;
    }
    if (key === CHAR_KEY || key === COMMIT_KEY) {
      throw new Error(`engine: ${key} names an entry, it is never pressed`);
    }
    if (this.awaitedLine !== undefined) {
      throw new Error(
        `engine: ${key} while the command line is open; the command line takes its keys`,
      );
    }
    if (this.modeNow === "insert" && (!key.startsWith("<") || key === "<"))
      this.typedNow = key;
    this.guard(() => {
      this.recordKeys([key]);
      this.processKey(key);
    });
  }

  /** One key, typed or fed. */
  private processKey(key: Key): void {
    if (ESCAPE_KEYS.includes(key)) {
      this.escape();
      return;
    }
    if (
      this.session &&
      !this.replaying &&
      (this.modeNow === "insert" || this.modeNow === "replace")
    ) {
      this.session.log.push({ key });
    }
    const result = step(
      this.parser,
      key,
      keymapMode(this.modeNow),
      this.keymap,
      this.lookupContext(),
    );
    this.parser = result.state;
    // A binding of the person's in insert mode: its keys are no part of
    // what the insert typed; what it feeds is, as it is typed.
    if (
      result.command?.kind === "feed" &&
      this.session &&
      !this.replaying &&
      (this.modeNow === "insert" || this.modeNow === "replace")
    ) {
      this.session.log.splice(-result.command.keys.length);
    }
    if (result.cancelled) {
      this.failedNow = true;
      if (this.oneCommand !== undefined && this.modeNow === "normal")
        this.backToInsert();
    }
    if (result.command) this.run(result.command);
  }

  /**
   * What a lookup depends on besides the keys: `.`'s replay and keys a
   * binding of the person's feeds see DevHub's defaults alone.
   */
  private lookupContext() {
    return {
      recording: this.shared.macro !== undefined,
      noremap: this.noremapNow || this.replaying,
      // Fed keys and `.` never see the menu (`InsertContext.menu`).
      menu: this.modeNow === "insert" && !this.fed && this.menuShown(),
      option: (name: string) => this.optionOf(name),
    };
  }

  private recordKeys(keys: readonly Key[]): void {
    if (this.shared.macro && this.feeding === 0)
      this.shared.macro.keys.push(...keys);
  }

  handleCommit(text: string): void {
    // While the shell runs, input is dropped (`interrupt`); while a result
    // is awaited it is held; a question takes keys.
    const wait = this.shared.wait;
    if (wait?.kind === "result") {
      this.shared.held.push({ commit: text });
      return;
    }
    if (wait || this.asked) return;
    if (this.modeNow === "insert") this.typedNow = text;
    this.guard(() => {
      this.recordKeys(graphemes(text).map((g) => g.text));
      this.processCommit(text);
    });
  }

  private processCommit(text: string): void {
    {
      if (this.awaitsChar) {
        const result = commit(this.parser, text);
        this.parser = result.state;
        if (result.command) this.run(result.command);
        return;
      }
      if (this.modeNow === "insert" || this.modeNow === "replace") {
        // Monaco has typed it: log it, take the cursors it left, and run
        // the mode's <Commit> entry, if it has one (replace mode overwrites).
        if (this.session && !this.replaying)
          this.session.log.push({ commit: text });
        this.cursorSet = clamp(
          this.buffer,
          this.placesToSet(this.view.insert.cursors()),
          this.modeNow,
        );
        const found = this.keymap.lookup(
          keymapMode(this.modeNow),
          [COMMIT_KEY],
          this.lookupContext(),
        );
        if (found.kind === "binding") {
          if (found.binding.kind !== "insert") {
            throw new Error(
              `engine: ${COMMIT_KEY} is bound to a ${found.binding.kind}`,
            );
          }
          this.run({
            kind: "insert",
            id: found.binding.id,
            chars: [text],
            keys: [],
          });
        }
        return;
      }
      // Outside insert mode a commit is no command: dropped, and what was
      // pending goes with it.
      this.parser = INITIAL;
    }
  }

  /** The line typed for `awaitedLine` (without its `:`, `/` or `?`). */
  handleLine(line: string): void {
    this.guard(() => {
      // The keys that type it again after the line's start (`lineStart`),
      // which fed keys get by themselves.
      const start = this.lineStart;
      const typed = line.startsWith(start)
        ? graphemes(line.slice(start.length)).map((g) => g.text)
        : ["<C-u>", ...graphemes(line).map((g) => g.text)];
      this.recordKeys([...typed, "<CR>"]);
      // Held keys that began it were recorded one by one: theirs too.
      const held = this.heldLine === undefined ? 0 : this.heldLineKeys;
      this.heldLine = undefined;
      const result = submitLine(this.parser, line);
      this.parser = result.state;
      const command = result.command;
      if (command === undefined) return;
      this.runLine(command, held + typed.length + 1);
    });
  }

  /** Run a line's `command`, `keys` the keys that typed it after its start (`runningLine`). */
  private runLine(command: Command, keys: number): void {
    const outer = this.runningLine;
    this.runningLine = keys;
    try {
      this.run(command);
    } finally {
      this.runningLine = outer;
    }
  }

  /** The command line was left without running it (`<Esc>`, `<BS>` on an empty line). */
  cancelLine(): void {
    if (this.awaitedLine === undefined) {
      throw new Error("engine: cancelLine with no command line open");
    }
    this.guard(() => {
      this.recordKeys(["<Esc>"]);
      this.leaveLine();
    });
  }

  /** The command line is left: nothing pending; `:` from visual mode has left visual mode (Vim). */
  private leaveLine(): void {
    const kind = this.awaitedLine;
    this.parser = INITIAL;
    this.heldLine = undefined;
    if (kind === ":" && isVisual(this.modeNow)) this.setMode("escape");
  }

  handleViewCursors(
    places: CursorPlaces,
    /** `"line"`: a triple-click's, Vim's mouse makes it visual line mode. */
    unit: "char" | "line" = "char",
  ): void {
    // A click while a question or a command waits moves nothing: the view
    // shows ours again.
    if (this.asked || this.shared.wait) {
      this.guard(() => undefined);
      return;
    }
    this.guard(() => {
      const selects = places.cursors.some(
        (c) =>
          c.head.lineNumber !== c.anchor.lineNumber ||
          c.head.column !== c.anchor.column,
      );
      // A selection made in insert mode is Vim's (insert) VISUAL: the
      // insert waits, as for `i_CTRL-O v`, and comes back after the visual
      // command or <Esc>.
      if (
        selects &&
        this.session &&
        this.oneCommand === undefined &&
        (this.modeNow === "insert" || this.modeNow === "replace")
      ) {
        this.oneCommand = this.modeNow;
        this.oneCommandAtEol = [];
        this.modeNow = "normal";
      }
      const visual = unit === "line" ? "visualLine" : "visual";
      if (this.modeNow === "normal" && selects)
        this.modeNow = transition(this.modeNow, visual);
      else if (isVisual(this.modeNow) && selects && unit === "line")
        this.modeNow = transition(this.modeNow, "visualLine");
      else if (isVisual(this.modeNow) && !selects)
        this.modeNow = transition(this.modeNow, "escape");
      this.parser = INITIAL;
      this.setCursors(this.placesToSet(places));
      // A click that ends (insert) VISUAL: back to the insert there.
      if (
        !selects &&
        this.oneCommand !== undefined &&
        this.modeNow === "normal"
      )
        this.backToInsert();
    });
  }

  // ---- EngineCore ------------------------------------------------------------

  setMode(event: ModeEvent, operator?: string): void {
    const next = transition(this.modeNow, event);
    const leavingVisual = isVisual(this.modeNow) && !isVisual(next);
    this.modeOperator = operator;
    try {
      this.modeNow = next;
    } finally {
      this.modeOperator = undefined;
    }
    let set = this.cursorSet;
    if (leavingVisual) set = collapse(set);
    this.cursorSet = clamp(this.buffer, set, next);
  }

  setCursors(set: CursorSet): void {
    this.cursorSet = clamp(this.buffer, set, this.modeNow);
  }

  placesToSet(places: CursorPlaces): CursorSet {
    // Not measured here: cursors are put where a window starts, and its
    // page may not be laid out then (a hidden Editor made again), where
    // nothing can be measured. A command measures it (`measureWant`).
    return {
      cursors: places.cursors.map((c) => ({
        head: c.head,
        anchor: c.anchor,
        wantX: UNRESOLVED,
      })),
      primary: places.primary,
    };
  }

  /**
   * Each curswant left to be measured (`placesToSet`), measured where its
   * cursor is: before a command runs here, the only reader of curswant.
   */
  private measureWant(): void {
    const set = this.cursorSet;
    if (!set.cursors.some((c) => Number.isNaN(c.wantX))) return;
    this.cursorSet = {
      ...set,
      cursors: set.cursors.map((c) =>
        Number.isNaN(c.wantX) ? { ...c, wantX: this.view.xOf(c.head) } : c,
      ),
    };
  }

  setMessage(message: Message | undefined): void {
    this.messageNow = message;
  }

  option(name: string): unknown {
    return this.optionOf(name);
  }

  emit(event: HookEvent): void {
    this.listener(event);
  }

  get fed(): boolean {
    return this.feeding > 0 || this.replaying;
  }

  continueFrom<T>(from: EngineCore, f: () => T): T {
    const fed = from.fed ? 1 : 0;
    this.feeding += fed;
    this.measureWant();
    try {
      return f();
    } finally {
      this.feeding -= fed;
    }
  }

  // ---- the loop --------------------------------------------------------------

  private run(command: Command): void {
    const before = this.session;
    const outer = this.runningKeys;
    const interrupted = this.oneCommand !== undefined;
    const waitBefore = this.shared.wait;
    this.runningKeys = command.keys;
    let outcome: Outcome;
    this.measureWant();
    try {
      outcome = this.execute(command, this);
    } finally {
      this.runningKeys = outer;
    }
    this.failedNow = outcome.failed;
    // The wait this command began (in this engine or, after a window
    // change, another): a command that failed goes no further.
    const began =
      this.shared.wait !== waitBefore ? this.shared.wait : undefined;
    if (began && outcome.failed) this.withdrawWait();
    this.syncInsertCursors();
    const loggedAs = this.loggedAs;
    this.loggedAs = undefined;
    if (loggedAs && this.session && !this.replaying) {
      this.session.log.splice(
        -command.keys.length,
        command.keys.length,
        ...loggedAs,
      );
    }
    if (this.restartAsked) {
      this.restartAsked = false;
      this.restart(command);
    }
    if (this.oneCommandAsked) {
      // i_CTRL-O: normal mode, the insert kept, until one command is done.
      this.oneCommandAsked = false;
      // Its own keys are no part of what the insert typed.
      if (this.session && !this.replaying) {
        this.session.log.splice(-command.keys.length);
      }
      this.oneCommand = this.modeNow;
      this.oneCommandAtEol = this.cursorSet.cursors.map((c) =>
        c.head.column === this.buffer.getLineMaxColumn(c.head.lineNumber)
          ? c.head.lineNumber
          : undefined,
      );
      this.modeNow = "normal";
      this.cursorSet = clamp(this.buffer, this.cursorSet, "normal");
      const then = this.oneCommandThen;
      this.oneCommandThen = [];
      if (then.length > 0) {
        // Fed: a macro being recorded has the key that asked for them.
        this.feeding++;
        try {
          for (const [index, key] of then.entries()) {
            this.processKey(key);
            const wait = this.shared.wait;
            if (wait) {
              wait.rest.push({
                keys: then.slice(index + 1),
                noremap: this.noremapNow,
              });
              break;
            }
          }
        } finally {
          this.feeding--;
        }
      }
      return;
    }
    if (
      interrupted &&
      this.oneCommand !== undefined &&
      this.modeNow === "normal"
    ) {
      this.backToInsert();
    }
    if (this.replaying || outcome.failed || !outcome.repeatable) return;
    const record = outcome.record ?? command;
    if (this.session && this.session !== before) this.session.command = record;
    // A waiting command is the last change once its answer went well.
    else if (began && this.shared.wait === began)
      began.record = { command: record };
    else this.shared.lastChange = { command: record };
  }

  // ---- insert sessions, undo, `.`, macros ------------------------------------

  get recording(): string | undefined {
    return this.shared.macro?.register;
  }

  get lastInserted(): string | undefined {
    return this.shared.lastInserted;
  }

  startRecording(register: string): void {
    if (this.shared.macro)
      throw new Error("engine: a macro is being recorded already");
    this.shared.macro = { register, keys: [] };
  }

  stopRecording(): readonly Key[] {
    const macro = this.shared.macro;
    if (!macro) throw new Error("engine: no macro is being recorded");
    this.shared.macro = undefined;
    const own = this.runningKeys.length + this.runningLine;
    return macro.keys.slice(0, Math.max(0, macro.keys.length - own));
  }

  beginInsert(
    options: InsertOptions,
    beforeEach: ((repetition: number) => void) | undefined,
  ): void {
    if (this.session) throw new Error("engine: insert mode began twice");
    this.session = { options, beforeEach, log: [] };
    // Monaco's cursors are the engine's from here on (a `.` types at them
    // before any `show`): give them to it first.
    this.view.showCursors(this.cursorSet, this.modeNow);
    const wasReplaying = this.replaying;
    this.replaying = true;
    try {
      this.beforeRepetition(0);
    } finally {
      this.replaying = wasReplaying;
    }
  }

  /**
   * The session's `beforeEach` for this repetition, then its edits and
   * placements given to the view, where the insert primitives type next.
   */
  private beforeRepetition(repetition: number): void {
    const beforeEach = this.session?.beforeEach;
    if (!beforeEach) return;
    beforeEach(repetition);
    this.view.showCursors(this.cursorSet, this.modeNow);
  }

  logAs(items: readonly InsertLogItem[]): void {
    if (
      !this.session ||
      (this.modeNow !== "insert" && this.modeNow !== "replace")
    ) {
      throw new Error("engine: logAs outside insert mode");
    }
    this.loggedAs = items;
  }

  restartInsert(): void {
    if (
      !this.session ||
      (this.modeNow !== "insert" && this.modeNow !== "replace")
    ) {
      throw new Error("engine: restartInsert outside insert mode");
    }
    this.restartAsked = true;
  }

  /**
   * Vim's start_arrow / stop_arrow: what the insert typed before `command`
   * (a cursor key) is the last change, and the insert goes on as a new one,
   * `i` (or `R`) with no count, its log empty: `.` types only what comes
   * after, the count is not repeated.
   */
  private restart(command: Command): void {
    const session = this.session;
    if (!session || this.replaying) return;
    session.log.splice(-command.keys.length);
    if (session.command && session.log.length > 0) {
      this.shared.lastChange = { command: session.command, log: session.log };
    }
    const id = this.modeNow === "replace" ? "replaceMode" : "insertBefore";
    const key = this.modeNow === "replace" ? "R" : "i";
    session.command = { kind: "action", id, chars: [], keys: [key] };
    session.log = [];
    session.options = { ...session.options, count: undefined };
    session.restarted = true;
  }

  oneNormalCommand(then: readonly Key[] = []): void {
    if (
      !this.session ||
      (this.modeNow !== "insert" && this.modeNow !== "replace")
    ) {
      throw new Error("engine: oneNormalCommand outside insert mode");
    }
    this.oneCommandAsked = true;
    this.oneCommandThen = then;
  }

  /** Back from `i_CTRL-O`'s command to the insert it interrupted. */
  private backToInsert(): void {
    const back = this.oneCommand;
    if (!back)
      throw new Error("engine: back to an insert with none interrupted");
    this.oneCommand = undefined;
    this.modeNow = back;
    const set = collapse(this.cursorSet);
    const atEol = this.oneCommandAtEol;
    this.oneCommandAtEol = [];
    // Vim's restart_edit: a cursor on its line's last character goes past
    // it when curswant is further right (`i<C-o>$`), or when it was at the
    // line's end before `<C-o>` and is still on that line (`A<C-o>zz`).
    const cursors = set.cursors.map((c, i) => {
      const text = this.buffer.getLineContent(c.head.lineNumber);
      const index = c.head.column - 1;
      if (text === "" || nextGrapheme(text, index) !== text.length) return c;
      const wasAtEol =
        atEol.length === set.cursors.length && atEol[i] === c.head.lineNumber;
      const wantsRight = c.wantX === "eol" || c.wantX > this.view.xOf(c.head);
      if (!wasAtEol && !wantsRight) return c;
      const head = { lineNumber: c.head.lineNumber, column: text.length + 1 };
      return { ...c, head, anchor: head };
    });
    this.cursorSet = clamp(this.buffer, { ...set, cursors }, back);
    this.syncInsertCursors();
  }

  /**
   * In insert and replace mode Monaco's cursors are where the insert
   * primitives type next: after a command placed the engine's (an edit
   * through `ctx.edit`, a placement, `i_CTRL-O`'s command), they are given
   * to the view at once, not only when the key is done, since one key may
   * run several commands (`.`, a count, `feedKeys`).
   */
  private syncInsertCursors(): void {
    if (this.modeNow === "insert" || this.modeNow === "replace")
      this.view.showCursors(this.cursorSet, this.modeNow);
  }

  undoStop(): void {
    if (this.noUndoStops === 0) this.buffer.pushStackElement();
  }

  oneUndoStep<T>(f: () => T): T {
    this.undoStop();
    this.noUndoStops++;
    try {
      return f();
    } finally {
      this.noUndoStops--;
      this.undoStop();
    }
  }

  undo(count: number): number {
    return this.history(count, () => this.buffer.undo());
  }

  redo(count: number): number {
    return this.history(count, () => this.buffer.redo());
  }

  private history(count: number, step: () => CursorPlaces | undefined): number {
    let done = 0;
    for (; done < count; done++) {
      const places = step();
      if (!places) break;
      this.cursorSet = clamp(
        this.buffer,
        this.placesToSet(places),
        this.modeNow,
      );
    }
    return done;
  }

  repeatLast(count: number | undefined): Outcome {
    const last = this.shared.lastChange;
    if (!last) return { failed: true };
    let command =
      count === undefined ? last.command : withCount(last.command, count);
    // `"1p...`: each `.` puts the next numbered register.
    const n = Number(command.register);
    if (command.register !== undefined && n >= 1 && n <= 8) {
      command = { ...command, register: String(n + 1) };
    }
    this.replaying = true;
    this.measureWant();
    try {
      const outcome = this.execute(command, this);
      if (!outcome.failed && last.log) {
        const session = this.session;
        if (!session) {
          throw new Error(
            "engine: a change with an insert log did not enter insert mode again",
          );
        }
        session.log = [...last.log];
        this.replay(last.log);
        this.leaveInsert();
      }
      this.shared.lastChange = { ...last, command };
      return { failed: outcome.failed };
    } finally {
      this.replaying = false;
    }
  }

  feedKeys(keys: readonly Key[], options: FeedOptions = {}): Outcome {
    // A command waits (`2@a` after the first waited): these keys go on after it.
    const waiting = this.shared.wait;
    if (waiting) {
      waiting.rest.push({ keys, noremap: options.noremap === true });
      return { failed: false };
    }
    if (this.feeding >= MAX_FEED_DEPTH) {
      this.messageNow = {
        text: "E223: マッピングが再帰しています",
        error: true,
      };
      return { failed: true };
    }
    this.feeding++;
    const noremapBefore = this.noremapNow;
    this.noremapNow = options.noremap === true;
    if (options.oneUndoStep) this.noUndoStops++;
    let line: CmdlineState | undefined;
    try {
      for (const [index, key] of keys.entries()) {
        // A command before changed the current window (`<C-w>j`, `:sp`):
        // the rest goes to its engine, between whole commands.
        if (
          index > 0 &&
          line === undefined &&
          !isPending(this.parser) &&
          this.awaitedLine === undefined &&
          this.session === undefined
        ) {
          const there = this.elsewhere();
          if (there !== undefined && "error" in there) {
            this.messageNow = { text: there.error, error: true };
            return { failed: true };
          }
          if (there !== undefined && there !== this) {
            return there.feedKeys(keys.slice(index), options);
          }
        }
        const kind = this.awaitedLine;
        if (kind !== undefined) {
          line ??= openCmdline(kind, this.lineStart);
          const result = cmdlineKey(line, key, this.cmdlineEnv);
          line = result.state;
          if (result.done === "submit") {
            const text = line.text;
            line = undefined;
            const submitted = submitLine(this.parser, text);
            this.parser = submitted.state;
            this.failedNow = false;
            if (submitted.command) this.run(submitted.command);
            if (this.failedNow) return { failed: true };
            if (this.suspendAt(keys, index)) return { failed: false };
          } else if (result.done === "cancel") {
            line = undefined;
            this.leaveLine();
          }
          continue;
        }
        this.failedNow = false;
        this.processKey(key);
        if (this.failedNow) return { failed: true };
        if (this.suspendAt(keys, index)) return { failed: false };
      }
      return { failed: false };
    } finally {
      this.feeding--;
      this.noremapNow = noremapBefore;
      if (options.oneUndoStep) {
        this.noUndoStops--;
        this.undoStop();
      }
    }
  }

  pressAction(
    binding: Extract<Binding, { kind: "action" }>,
    count: number | undefined,
  ): Outcome {
    const result = pressAction(
      count === undefined ? this.parser : { ...this.parser, count },
      binding,
    );
    this.parser = result.state;
    this.failedNow = false;
    // Run from the line, its keys are the line's (`runningKeys`).
    if (result.command) this.run({ ...result.command, keys: this.runningKeys });
    return { failed: this.failedNow };
  }

  /** A command among fed `keys` began to wait at `index`: the keys after it wait with it. */
  private suspendAt(keys: readonly Key[], index: number): boolean {
    const wait = this.shared.wait;
    if (!wait) return false;
    wait.rest.push({ keys: keys.slice(index + 1), noremap: this.noremapNow });
    return true;
  }

  /** Type an insert log again, through the same insert-mode entries. */
  private replay(log: readonly InsertLogItem[]): void {
    for (const item of log) {
      if ("commit" in item) {
        this.view.insert.type(item.commit);
        this.processCommit(item.commit);
      } else {
        this.processKey(item.key);
      }
    }
  }

  /** The end of insert or replace mode: the count's repetitions, the record, the cursor left. */
  private leaveInsert(): void {
    const session = this.session;
    if (session) {
      const count = session.options.count ?? 1;
      const wasReplaying = this.replaying;
      this.replaying = true;
      try {
        for (let i = 1; i < count; i++) {
          this.beforeRepetition(i);
          this.replay(session.log);
        }
      } finally {
        this.replaying = wasReplaying;
      }
      this.session = undefined;
      this.shared.lastInserted = insertedText(session.log);
      if (
        !this.replaying &&
        session.command &&
        !(session.restarted === true && session.log.length === 0)
      ) {
        this.shared.lastChange = { command: session.command, log: session.log };
      }
    }
    const mode = this.modeNow;
    this.modeNow = transition(mode, "escape");
    const moved: CursorSet = {
      cursors: this.cursorSet.cursors.map((c) => {
        const line = this.buffer.getLineContent(c.head.lineNumber);
        const column = previousGrapheme(line, c.head.column - 1) + 1;
        const head = { lineNumber: c.head.lineNumber, column };
        return { head, anchor: head, wantX: this.view.xOf(head) };
      }),
      primary: this.cursorSet.primary,
    };
    this.cursorSet = clamp(this.buffer, moved, this.modeNow);
    this.undoStop();
  }

  /** `<Esc>`: one thing at a time. */
  private escape(): void {
    if (isPending(this.parser)) {
      this.parser = INITIAL;
      if (this.oneCommand !== undefined && this.modeNow === "normal")
        this.backToInsert();
      return;
    }
    const mode = this.modeNow;
    if (this.oneCommand !== undefined) {
      if (isVisual(mode)) this.setMode("escape");
      this.backToInsert();
      return;
    }
    if (mode === "insert" || mode === "replace") {
      // Leave insert mode as Vim does: the cursor one grapheme left.
      this.leaveInsert();
      return;
    }
    if (isVisual(mode)) {
      this.setMode("escape");
      return;
    }
    if (this.cursorSet.cursors.length > 1) {
      const primary = this.cursorSet.cursors[this.cursorSet.primary];
      this.cursorSet = { cursors: [primary], primary: 0 };
    }
  }

  /**
   * Run `work`; after it, show the cursors. If it throws, put the engine
   * back to plain normal mode (nothing pending, the undo group closed, no
   * selection), say so, and rethrow: with every cleanup that threw too.
   */
  private guard(work: () => void): void {
    const typed = this.typedNow;
    this.typedNow = undefined;
    try {
      work();
      // The answer is for the text as the command that waits left it.
      const wait = this.shared.wait;
      if (wait && wait.version === undefined) {
        wait.version = wait.engine.buffer.getVersionId();
      }
      if (this.asked && this.asked.version === undefined) {
        this.asked.version = this.buffer.getVersionId();
      }
      this.show();
      this.listener(
        typed !== undefined && this.modeNow === "insert"
          ? { type: "inputDone", typed }
          : { type: "inputDone" },
      );
    } catch (error) {
      const failures: unknown[] = [error];
      const attempt = (cleanup: () => void) => {
        try {
          cleanup();
        } catch (also) {
          failures.push(also);
        }
      };
      this.parser = INITIAL;
      this.session = undefined;
      this.replaying = false;
      this.asked = undefined;
      const wait = this.shared.wait;
      if (wait?.engine === this) {
        attempt(() => {
          wait.cancel();
        });
        this.endWait(wait);
      }
      // What was typed meanwhile goes with the command (it may have thrown
      // in its answer, the wait already over), unless another engine waits.
      if (this.shared.wait === undefined) this.shared.held = [];
      this.heldLine = undefined;
      if (this.holdingUndo) {
        this.holdingUndo = false;
        this.noUndoStops--;
      }
      this.oneCommand = undefined;
      this.oneCommandAtEol = [];
      this.oneCommandAsked = false;
      this.oneCommandThen = [];
      const from = this.mode_;
      this.mode_ = "normal";
      this.failedNow = true;
      if (from !== "normal") {
        attempt(() => this.listener({ type: "mode", from, to: "normal" }));
      }
      attempt(() => {
        this.cursorSet = clamp(this.buffer, collapse(this.cursorSet), "normal");
      });
      attempt(() => this.buffer.pushStackElement());
      attempt(() => this.show());
      this.messageNow = {
        text: `E: ${error instanceof Error ? error.message : String(error)}`,
        error: true,
      };
      if (failures.length === 1) throw error;
      throw new AggregateError(
        failures,
        "engine: a command threw, and so did putting the engine back to normal mode",
      );
    }
  }

  /** Tell the view the cursors and whether its input is editable. */
  private show(): void {
    const editable = this.modeNow === "insert" || this.modeNow === "replace";
    this.view.setInputEditable(editable);
    this.view.showCursors(this.cursorSet, this.modeNow);
    const primary = this.cursorSet.cursors[this.cursorSet.primary];
    this.view.reveal(primary.head, "minimal");
  }
}

/** Every selection collapsed to its head (leaving visual mode). */
function collapse(set: CursorSet): CursorSet {
  return normalise(
    {
      cursors: set.cursors.map((c) => ({ ...c, anchor: c.head })),
      primary: set.primary,
    },
    "normal",
  );
}
