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
 * A command that throws leaves the engine in normal mode with nothing
 * pending and the undo group closed, and the error goes on up (the page
 * reports it; a test fails), after it is shown as the message: it is a bug,
 * never something to swallow.
 *
 * What a command does is the executor's (`execute.ts`), which the registries
 * drive; the engine owns the state it runs against (`EngineCore`).
 */

import type { TextBuffer } from "./buffer";
import { clamp, isVisual, normalise } from "./cursors";
import { CHAR_KEY, COMMIT_KEY } from "./keys";
import { keymapMode, transition, type ModeEvent } from "./modes";
import type { Command, Keymap, LineKind, ParserState } from "./parser";
import {
  awaitedLine,
  awaitsChar,
  commit,
  INITIAL,
  isPending,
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
import type { Table } from "./table";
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
  /** A listing (`:ls`, `:reg`), drawn as a table in the panel. */
  readonly table?: Table;
  /** A shell command's output (`:!`), drawn monospace in the panel. */
  readonly output?: boolean;
}

/** How a command went: `failed` is Vim's beep (a macro stops, no `.` record). */
export interface Outcome {
  readonly failed: boolean;
  /** `.` repeats it (its entry says so). */
  readonly repeatable?: boolean;
  /** What `.` repeats, when not the command itself (a visual operator: the amount of text). */
  readonly record?: Command;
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
  /** Places with curswant set again from where they are (after an undo, a click). */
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
  feedKeys(
    keys: readonly Key[],
    options?: { readonly oneUndoStep?: boolean },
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
}

export interface EngineOptions {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  readonly keymap: Keymap;
  readonly execute: Executor;
  /** The cursors to start with (default: one at 1:1). */
  readonly cursors?: CursorPlaces;
  readonly mode?: Mode;
  /** An option's value; default: none is known (every lookup is `undefined`). */
  readonly option?: (name: string) => unknown;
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
}

/** An ex command waiting for the shell (`suspendForShell`). */
interface ShellWait {
  readonly answer: (outcome: ShellOutcome) => void;
  readonly cancel: () => void;
  readonly resume: (outcome: ShellOutcome) => boolean;
  /**
   * The buffer's version once the command that started it has ended: the
   * answer is for that text.
   */
  version: number | undefined;
}

export class Engine implements EngineCore {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  private readonly keymap: Keymap;
  private readonly execute: Executor;
  private readonly optionOf: (name: string) => unknown;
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
        readonly options: InsertOptions;
        readonly beforeEach: ((repetition: number) => void) | undefined;
        log: InsertLogItem[];
        command?: Command;
      }
    | undefined;
  private readonly shared: EngineShared;
  private readonly elsewhere: () => Handoff;
  /** `.` is replaying: nothing is logged or recorded as the last change. */
  private replaying = false;
  /** Keys are fed (`feedKeys`), not typed: a macro does not record them. */
  private feeding = 0;
  private noUndoStops = 0;
  /** `i_CTRL-O`: the insert or replace mode its one command returns to. */
  private oneCommand: Mode | undefined;
  private oneCommandAsked = false;
  /** Keys fed at once in `i_CTRL-O`'s normal mode (`oneNormalCommand`'s `then`). */
  private oneCommandThen: readonly Key[] = [];
  /** The operator changing the mode now (`setMode`), for the mode hook. */
  private modeOperator: string | undefined;
  /** Per cursor, at `i_CTRL-O`: its line when it was at the line's end. */
  private oneCommandAtEol: readonly (number | undefined)[] = [];
  /** The keys of the command being run (`stopRecording` leaves them out). */
  private runningKeys: readonly Key[] = [];
  /** An ex command waiting for the shell (`suspendForShell`). */
  private shellWait: ShellWait | undefined;
  /** A command's question waiting for its key (`suspendForKey`). */
  private asked:
    | {
        readonly question: Question;
        readonly answer: (key: Key) => boolean;
        /** The buffer's version once the command that asked has ended: the answer is for that text. */
        version: number | undefined;
      }
    | undefined;
  /** The undo step a command that asks holds open until it is done. */
  private questionHold = false;
  /** `start` of `suspendForShell` has returned. */
  private shellStarted = true;

  constructor(options: EngineOptions) {
    this.buffer = options.buffer;
    this.view = options.view;
    this.keymap = options.keymap;
    this.execute = options.execute;
    this.optionOf = options.option ?? (() => undefined);
    this.listener = options.listener ?? (() => undefined);
    this.cmdlineEnv = options.cmdlineEnv ?? {
      history: () => [],
      register: () => undefined,
    };
    this.shared = options.shared ?? new EngineShared();
    this.elsewhere = options.elsewhere ?? (() => undefined);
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

  /** Whether an ex command waits for the shell: input is dropped, CTRL-C cancels. */
  get waiting(): boolean {
    return this.shellWait !== undefined;
  }

  /**
   * CTRL-C while `waiting`: stop the shell; the command ends with
   * "Interrupted" and changes nothing. (Keys typed meanwhile are dropped:
   * Vim does not read them before the command ends either, and a queue
   * of them would run against text the answer changes.)
   */
  interrupt(): void {
    const wait = this.shellWait;
    if (!wait)
      throw new Error("engine: interrupt with no shell command running");
    wait.cancel();
    this.finishShell(wait, { error: "Interrupted" });
  }

  suspendForShell(
    start: (done: (outcome: ShellOutcome) => void) => { cancel(): void },
    resume: (outcome: ShellOutcome) => boolean,
  ): boolean {
    if (this.feeding > 0 || this.replaying) return false;
    if (this.shellWait) throw new Error("engine: a shell command is running");
    const answer = (outcome: ShellOutcome) => {
      const wait = this.shellWait;
      if (wait === undefined || wait.answer !== answer) {
        // After an interrupt the answer of the stopped command comes late.
        if (!this.shellStarted) {
          throw new Error("engine: the shell answered before it had started");
        }
        return;
      }
      this.finishShell(wait, outcome);
    };
    this.shellStarted = false;
    const job = start(answer);
    this.shellStarted = true;
    this.shellWait = {
      answer,
      cancel: () => {
        job.cancel();
      },
      resume,
      version: undefined,
    };
    return true;
  }

  get question(): Question | undefined {
    return this.asked?.question;
  }

  suspendForKey(question: Question, answer: (key: Key) => boolean): boolean {
    if (this.feeding > 0 || this.replaying) return false;
    if (this.asked) throw new Error("engine: a question is asked already");
    if (!this.questionHold) {
      this.undoStop();
      this.noUndoStops++;
      this.questionHold = true;
    }
    this.asked = { question, answer, version: undefined };
    return true;
  }

  withdrawQuestion(): void {
    this.asked = undefined;
    this.releaseQuestion();
  }

  /** A key while a question waits: one of its answers runs, any other is dropped. */
  private answerQuestion(key: Key): void {
    const asked = this.asked;
    if (!asked?.question.answers.some((a) => a.key === key)) return;
    this.asked = undefined;
    this.guard(() => {
      if (this.buffer.getVersionId() !== asked.version) {
        // The text changed meanwhile (a reload): what it asks about moved.
        this.releaseQuestion();
        this.messageNow = {
          text: "E: the text changed while the question waited",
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
        this.releaseQuestion();
      }
    });
  }

  /** The command asks no more: its undo step closes. */
  private releaseQuestion(): void {
    if (this.asked || !this.questionHold) return;
    this.questionHold = false;
    this.noUndoStops--;
    this.undoStop();
  }

  /** The answer: the command goes on in one undo step, unless the text moved on. */
  private finishShell(wait: ShellWait, outcome: ShellOutcome): void {
    this.shellWait = undefined;
    this.guard(() => {
      if (this.buffer.getVersionId() !== wait.version) {
        this.messageNow = {
          text: "E: the text changed while the shell command ran",
          error: true,
        };
        this.failedNow = true;
        return;
      }
      this.failedNow = false;
      const ok = this.oneUndoStep(() => wait.resume(outcome));
      this.failedNow = !ok;
    });
  }

  handleKey(key: Key): void {
    if (this.shellWait) {
      if (key === "<C-c>") this.interrupt();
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
      {
        recording: this.shared.macro !== undefined,
        option: (name) => this.optionOf(name),
      },
    );
    this.parser = result.state;
    if (result.cancelled) {
      this.failedNow = true;
      if (this.oneCommand !== undefined && this.modeNow === "normal")
        this.backToInsert();
    }
    if (result.command) this.run(result.command);
  }

  private recordKeys(keys: readonly Key[]): void {
    if (this.shared.macro && this.feeding === 0)
      this.shared.macro.keys.push(...keys);
  }

  handleCommit(text: string): void {
    // While the shell runs, input is dropped (`interrupt`); a question takes keys.
    if (this.shellWait || this.asked) return;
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
          {
            recording: this.shared.macro !== undefined,
            option: (name) => this.optionOf(name),
          },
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
      const result = submitLine(this.parser, line);
      this.parser = result.state;
      if (result.command) this.run(result.command);
    });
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
    if (kind === ":" && isVisual(this.modeNow)) this.setMode("escape");
  }

  handleViewCursors(places: CursorPlaces): void {
    // A click while a question waits moves nothing: the view shows ours again.
    if (this.asked) {
      this.guard(() => undefined);
      return;
    }
    this.guard(() => {
      const selects = places.cursors.some(
        (c) =>
          c.head.lineNumber !== c.anchor.lineNumber ||
          c.head.column !== c.anchor.column,
      );
      if (this.modeNow === "normal" && selects)
        this.modeNow = transition(this.modeNow, "visual");
      else if (isVisual(this.modeNow) && !selects)
        this.modeNow = transition(this.modeNow, "escape");
      this.parser = INITIAL;
      this.setCursors(this.placesToSet(places));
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
    return {
      cursors: places.cursors.map((c) => ({
        head: c.head,
        anchor: c.anchor,
        wantX: this.view.xOf(c.head),
      })),
      primary: places.primary,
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
    this.runningKeys = command.keys;
    let outcome: Outcome;
    try {
      outcome = this.execute(command, this);
    } finally {
      this.runningKeys = outer;
    }
    this.failedNow = outcome.failed;
    this.syncInsertCursors();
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
          for (const key of then) this.processKey(key);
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
    const own = this.runningKeys.length;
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

  feedKeys(
    keys: readonly Key[],
    options: { readonly oneUndoStep?: boolean } = {},
  ): Outcome {
    if (this.feeding >= MAX_FEED_DEPTH) {
      this.messageNow = { text: "E223: recursive mapping", error: true };
      return { failed: true };
    }
    this.feeding++;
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
          } else if (result.done === "cancel") {
            line = undefined;
            this.leaveLine();
          }
          continue;
        }
        this.failedNow = false;
        this.processKey(key);
        if (this.failedNow) return { failed: true };
      }
      return { failed: false };
    } finally {
      this.feeding--;
      if (options.oneUndoStep) {
        this.noUndoStops--;
        this.undoStop();
      }
    }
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
      if (!this.replaying && session.command) {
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
    try {
      work();
      if (this.shellWait && this.shellWait.version === undefined) {
        this.shellWait.version = this.buffer.getVersionId();
      }
      if (this.asked && this.asked.version === undefined) {
        this.asked.version = this.buffer.getVersionId();
      }
      this.show();
      this.listener({ type: "inputDone" });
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
      if (this.questionHold) {
        this.questionHold = false;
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
