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
 * `docs/language-servers.md` "Async results"): one `CommandWait` at a time,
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

import { selectionStart } from "./targets";
import { replaceMode } from "./insert/replace";
import { insertBefore } from "./actions/insertEntry";
import { resolveWantX } from "./run";
import {
  vimError,
  coded,
  uncoded,
  type EditorError,
} from "../../model/vimErrors";
import { failureText } from "../../model/failure";
import type { ShellOutcome } from "../../model/shellRequest";
import { isPlainChar } from "../../model/vimKeys";
import type { TextBuffer } from "./buffer";
import { UNRESOLVED } from "./change";
import { clampSet, mapThroughEdits, normalise } from "./cursors";
import {
  typedText,
  parseKeys,
  COMMIT_KEY,
  ESCAPE_KEYS,
  isEntryMark,
} from "./keys";
import { keymapMode, transition, type ModeEvent } from "./modes";
import {
  type BoundTo,
  type Command,
  type Keymap,
  type ParserState,
  type StepResult,
  awaitedLine,
  awaitsChar,
  commit,
  INITIAL,
  isPending,
  press,
  step,
  submitLine,
} from "./parser";
import { bindingOf, type KeyedEntry } from "./keymapTables";
import { keyNotation } from "./entryKeys";
import { nextGrapheme, previousGrapheme } from "./text";
import {
  type CmdlineKind,
  cmdlineKey,
  openCmdline,
  type CmdlineEnv,
  type CmdlineState,
} from "./cmdline";
import { lineStart } from "./ex/parse";
import type {
  HookEvent,
  InsertOptions,
  CommandQuestion,
  BreaksUndo,
} from "./context";
import { insertedText, withCount, type InsertLogItem } from "./repeat";
import {
  NO_CLOCK,
  type EngineClock,
  type PendingAnswer,
  waitedFor,
} from "./pending";
import {
  primaryOf,
  isTyping,
  isVisual,
  oneCaret,
  placesOf,
  pos,
  posEquals,
  type CursorPlaces,
  type CursorSet,
  type Key,
  type Mode,
  type MouseUnit,
  type TextEdit,
} from "./types";
import type { InsertPrimitives, WindowView } from "./view";
import {
  type EngineMessage,
  type Outcome,
  type FeedOptions,
  type EngineCore,
  type KeyHandoff,
  takesNoKeys,
  type Executor,
  EngineShared,
  type CommandWait,
  type FedRun,
  type WaitingFor,
  errorMessage,
} from "./engineCore";
import { limitLength } from "../../model/amounts";

/** How deep fed keys may feed keys (a macro running itself): Vim's 'maxmapdepth'. */
const MAX_FEED_DEPTH = 1000;

/** What was typed while something was waited for, dropped because it did not come: said so. */
export function droppedKeys(n: number): string {
  return `待機中に入力した ${String(n)} 個のキーを破棄しました`;
}

export interface EngineOptions {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  readonly keymap: Keymap;
  readonly execute: Executor;
  /** The cursors to start with (default: one at 1:1). */
  readonly cursors?: CursorPlaces;
  /** `cursors` is a place opened, not where the window was (`EngineCore.arrive`). */
  readonly arriving?: boolean;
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
  readonly elsewhere?: () => KeyHandoff;
  /** The deadlines' and the busy status's timers (`pending.ts`); default: none fires. */
  readonly clock?: EngineClock;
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
  private messageNow: EngineMessage | undefined;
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
  private readonly elsewhere: () => KeyHandoff;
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
  private readonly clock: EngineClock;
  private readonly wake: (f: () => void) => void;
  /** The command line typed by held keys so far (`takeHeld`): the page's line starts with it. */
  private heldLine: CmdlineState | undefined;
  /** How many held keys typed `heldLine` (its `<CR>` included at its submit): its `runningLine`. */
  private heldLineKeys = 0;
  /** A command's question waiting for its key (`suspendForKey`). */
  private asked:
    | {
        readonly question: CommandQuestion;
        readonly answer: (key: Key) => boolean;
        /** The buffer's version once the command that asked has ended: the answer is for that text. */
        version: number | undefined;
      }
    | undefined;
  /** The undo step a command that asks or waits for a result holds open until it is done. */
  private holdingUndo = false;
  /** The cursors shown next are at a place opened (`arrive`). */
  private arriving = false;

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
    const places = options.cursors ?? oneCaret(pos(1, 1));
    this.cursorSet = clampSet(
      this.buffer,
      this.placesToSet(places),
      this.modeNow,
    );
    // Begun in insert or replace mode, its insert is there from the start:
    // what is typed is logged, and `<Esc>` ends it, as after `i`.
    if (isTyping(this.mode_))
      this.session = { options: {}, beforeEach: undefined, log: [] };
    this.arriving = options.arriving === true;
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

  get returnsTo(): Mode | undefined {
    return this.oneCommand;
  }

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

  /** The command part typed (`d/`, `3:`), to go on with it later (`goOnWith`). */
  get partTyped(): ParserState {
    return this.parser;
  }

  /** The command part typed is `part` again, as it was left. */
  goOnWith(part: ParserState): void {
    this.guard(() => {
      this.parser = part;
    });
  }

  /** The command line the engine waits for (`:`, `/`, `?`), or `undefined`. */
  get awaitedLine(): CmdlineKind | undefined {
    return awaitedLine(this.parser);
  }

  /** Whether a command is part typed, or its line awaited: the next key is that command's. */
  get inCommand(): boolean {
    return this.pending || this.awaitedLine !== undefined;
  }

  /** Whether the next key starts a command: plain normal mode, with nothing part typed, asked or awaited. */
  get idle(): boolean {
    return (
      this.mode === "normal" && !this.inCommand && this.question === undefined
    );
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

  /**
   * Whether the window types what is given it as text (an IME's commit, a
   * drop): insert or replace mode, where nothing else takes it first (a
   * character argument, a command that waits, a question). Its input can be
   * edited only then.
   */
  get typesText(): boolean {
    return (
      isTyping(this.modeNow) &&
      !this.awaitsChar &&
      this.shared.wait === undefined &&
      this.asked === undefined
    );
  }

  get message(): EngineMessage | undefined {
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
      wait.engine.messageNow = errorMessage(vimError.interrupted);
      return false;
    });
  }

  /** This engine goes (its window's editor is disposed): a wait of its own ends unanswered. */
  abandon(): void {
    if (this.shared.wait?.engine === this) this.withdrawWait();
  }

  /** A wait of this engine's, just begun: one at a time. */
  private newWait(
    asks: Pick<
      CommandWait,
      "kind" | "about" | "cancel" | "stale" | "ignoreChanges"
    >,
  ): CommandWait {
    if (this.shared.wait)
      throw new Error("engine: a command is waiting already");
    return {
      ...asks,
      engine: this,
      version: undefined,
      busy: false,
      timers: [],
      record: undefined,
      rest: [],
    };
  }

  suspendForShell(
    start: (done: (outcome: ShellOutcome) => void) => { cancel(): void },
    resume: (outcome: ShellOutcome) => boolean,
  ): boolean {
    if (this.fed) return false;
    let started = false;
    const wait = this.newWait({
      kind: "shell",
      about: undefined,
      cancel: () => {
        job.cancel();
      },
      stale: uncoded("シェルコマンドの実行中にテキストが変更されました"),
      ignoreChanges: false,
    });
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
    pending: PendingAnswer<T>,
    deadlineMs: number | "person" | "none",
    resume: (value: T) => boolean,
    ignoreChanges = false,
  ): void {
    const wait = this.newWait({
      kind: "result",
      about: waitedFor(pending),
      cancel: () => {
        pending.cancel();
      },
      stale: uncoded(`${pending.server} を待つ間にバッファが変更されました`),
      ignoreChanges,
    });
    this.holdUndo();
    this.shared.wait = wait;
    const failing = (error: EditorError) => () => {
      this.messageNow = errorMessage(error);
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
        const words = failureText(error);
        this.wake(() => {
          this.answerWait(
            wait,
            failing(uncoded(`${pending.server}: ${words}`)),
          );
        });
      },
    );
    // A person's choice has no deadline and is not a wait to show.
    if (deadlineMs === "person") return;
    wait.timers.push(
      this.clock.after(this.clock.waitAfterMs, () => {
        this.wake(() => {
          if (this.shared.wait === wait) wait.busy = true;
        });
      }),
    );
    if (deadlineMs === "none") return;
    wait.timers.push(
      this.clock.after(deadlineMs, () => {
        this.wake(() => {
          if (this.shared.wait !== wait) return;
          wait.cancel();
          this.answerWait(
            wait,
            failing(
              uncoded(
                `${pending.server} が ${pending.what} に ${limitLength(deadlineMs)}以内に応答しませんでした`,
              ),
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
  private endWait(wait: CommandWait): void {
    for (const stop of wait.timers.splice(0)) stop();
    if (this.shared.wait === wait) this.shared.wait = undefined;
  }

  /**
   * The answer (or the failure `go` says): the command goes on, unless the
   * text moved on; then the fed keys after it, then what was typed
   * meanwhile. On a failure both are dropped, and the message says how many
   * typed inputs were.
   */
  private answerWait(wait: CommandWait, go: () => boolean): void {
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
        this.messageNow = errorMessage(wait.stale);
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
      if (takesNoKeys(there)) {
        this.messageNow = errorMessage(there.error);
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
      if (takesNoKeys(there)) return;
      (there ?? this).takeHeld();
    }
  }

  /**
   * The inputs typed while a command waited that no engine could take
   * after it (the current window's file was being read): the page gives
   * them as typed, and the page holds them until the read is done. Empty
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
    const said = droppedKeys(n);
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
      this.recordKeys(typedText(item.commit));
      // Monaco types a commit in insert mode before the engine hears it.
      if (this.typesText) this.view.insert.type(item.commit);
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
      const command = this.take(submitLine(this.parser, result.state.text));
      if (command) this.runLine(command, this.heldLineKeys);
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

  get question(): CommandQuestion | undefined {
    return this.asked?.question;
  }

  suspendForKey(
    question: CommandQuestion,
    answer: (key: Key) => boolean,
  ): boolean {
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
        this.messageNow = errorMessage(
          uncoded("質問の待機中にテキストが変更されました"),
        );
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
    if (isEntryMark(key)) {
      throw new Error(`engine: ${key} names an entry, it is never pressed`);
    }
    if (this.awaitedLine !== undefined) {
      throw new Error(
        `engine: ${key} while the command line is open; the command line takes its keys`,
      );
    }
    if (this.modeNow === "insert" && isPlainChar(key)) this.typedNow = key;
    this.guard(() => {
      this.recordKeys([key]);
      this.processKey(key);
    });
  }

  /**
   * `keys` at once, by DevHub's own bindings: what is chosen from a menu,
   * which does the same whatever the person's keys are.
   */
  feed(keys: readonly Key[]): void {
    this.guard(() => {
      this.recordKeys(keys);
      this.feedKeys(keys, { noremap: true });
    });
  }

  /**
   * What `entry` does in this mode, asked for by its name and not by a key:
   * whatever the person's keys are, and as if typed (the menu is seen, a
   * macro records DevHub's keys for it). While something waits (a command,
   * a question, a line) it does nothing: that has the keys.
   */
  act(entry: KeyedEntry): void {
    if (this.shared.wait || this.asked || this.awaitedLine !== undefined)
      return;
    this.guard(() => {
      const [first] = entry.keys;
      const keys = first === undefined ? [] : parseKeys(keyNotation(first));
      this.recordKeys(keys);
      this.typedLog?.push(...keys.map((key) => ({ key })));
      const { command } = this.press(this.parser, bindingOf(entry), keys);
      if (command) this.run(command);
    });
  }

  /** What the insert typed so far, where what is typed now is its: a text is typed, and not by `.`. */
  private get typedLog(): InsertLogItem[] | undefined {
    return this.replaying || !isTyping(this.modeNow)
      ? undefined
      : this.session?.log;
  }

  /** One key, typed or fed. */
  private processKey(key: Key): void {
    if (ESCAPE_KEYS.includes(key)) {
      this.escape();
      return;
    }
    this.typedLog?.push({ key });
    const result = step(
      this.parser,
      key,
      keymapMode(this.modeNow),
      this.keymap,
      this.lookupContext(),
    );
    // A binding of the person's in insert mode: its keys are no part of
    // what the insert typed; what it feeds is, as it is typed.
    if (result.command?.kind === "feed")
      this.typedLog?.splice(-result.command.keys.length);
    const command = this.take(result);
    if (command) this.run(command);
  }

  /**
   * What the parser made of a key, a commit or a line: its state, and the
   * command to run. What was dropped has failed, and an absent key says so
   * (`absentKeys.ts`), each once.
   */
  private take(result: StepResult): Command | undefined {
    this.parser = result.state;
    if (!result.cancelled) return result.command;
    this.failedNow = true;
    const { absent } = result;
    if (absent !== undefined && !this.shared.absentSaid.has(absent)) {
      this.shared.absentSaid.add(absent);
      this.messageNow = errorMessage(uncoded(absent));
    }
    this.oneCommandDone();
    return undefined;
  }

  /** What was pending is given up: nothing, but for an absent key, which says so all the same. */
  private drop(): void {
    const { absent } = this.parser;
    this.parser = INITIAL;
    if (absent !== undefined)
      this.take({ state: INITIAL, cancelled: true, absent: absent.say });
  }

  /**
   * What a lookup depends on besides the keys: `.`'s replay and keys a
   * binding of the person's feeds see DevHub's defaults alone.
   */
  private lookupContext() {
    return {
      recording: this.shared.macro !== undefined,
      noremap: this.bare,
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
      this.recordKeys(typedText(text));
      this.processCommit(text);
    });
  }

  private processCommit(text: string): void {
    {
      if (this.awaitsChar) {
        const command = this.take(commit(this.parser, text));
        if (command) this.run(command);
        return;
      }
      if (isTyping(this.modeNow)) {
        // Monaco has typed it: log it, take the cursors it left, and run
        // the mode's <Commit> entry, if it has one (replace mode overwrites).
        this.typedLog?.push({ commit: text });
        this.takeInsertCursors();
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
      this.drop();
    }
  }

  /** The line typed for `awaitedLine` (without its `:`, `/` or `?`). */
  handleLine(line: string): void {
    this.guard(() => {
      // The keys that type it again after the line's start (`lineStart`),
      // which fed keys get by themselves.
      const start = this.lineStart;
      const typed = line.startsWith(start)
        ? typedText(line.slice(start.length))
        : ["<C-u>", ...typedText(line)];
      this.recordKeys([...typed, "<CR>"]);
      // Held keys that began it were recorded one by one: theirs too.
      const held = this.heldLine === undefined ? 0 : this.heldLineKeys;
      this.heldLine = undefined;
      const command = this.take(submitLine(this.parser, line));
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

  /** The command line is left: nothing pending; `:` from visual mode has left visual mode, the cursor at the selection's start (Vim). */
  private leaveLine(): void {
    const kind = this.awaitedLine;
    this.drop();
    this.heldLine = undefined;
    const mode = this.modeNow;
    if (kind !== ":" || !isVisual(mode)) return;
    const { cursors, primary } = this.cursorSet;
    const { tabSize } = this.buffer.getOptions();
    const starts = cursors.map((cursor) => {
      const start = selectionStart(this.buffer, cursor, mode, tabSize);
      return { head: start, anchor: start };
    });
    this.setMode("escape");
    this.setCursors(this.placesToSet({ cursors: starts, primary }));
  }

  handleViewCursors(places: CursorPlaces, unit: MouseUnit = "char"): void {
    // A click while a question or a command waits moves nothing: the view
    // shows ours again.
    if (this.asked || this.shared.wait) {
      this.guard(() => undefined);
      return;
    }
    this.guard(() => {
      const selects = places.cursors.some((c) => !posEquals(c.head, c.anchor));
      // A selection made in insert mode is Vim's (insert) VISUAL: the
      // insert waits, as for `i_CTRL-O v`, and comes back after the visual
      // command or <Esc>.
      if (
        selects &&
        this.session &&
        this.oneCommand === undefined &&
        isTyping(this.modeNow)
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
      if (!selects) this.oneCommandDone();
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
    this.cursorSet = clampSet(this.buffer, set, next);
  }

  setCursors(set: CursorSet): void {
    this.cursorSet = clampSet(this.buffer, set, this.modeNow);
  }

  carryCursors(edits: readonly TextEdit[]): void {
    this.setCursors(mapThroughEdits(this.cursorSet, edits));
  }

  showCarried(): void {
    this.view.showCursors(this.cursorSet, this.modeNow);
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

  takeInsertCursors(): void {
    this.setCursors(this.placesToSet(this.insert.cursors()));
  }

  /**
   * Each curswant left to be measured (`placesToSet`), measured where its
   * cursor is: before a command runs here, the only reader of curswant.
   */
  private measureWant(): void {
    this.cursorSet = resolveWantX(this, this.cursorSet);
  }

  arrive(): void {
    this.arriving = true;
  }

  setMessage(message: EngineMessage | undefined): void {
    this.messageNow = message;
  }

  option(name: string): unknown {
    return this.optionOf(name);
  }

  emit(event: HookEvent): void {
    this.listener(event);
  }

  /** The keys are read without the person's bindings: `.`, a count's repetitions, `:normal!`, what a binding feeds. */
  private get bare(): boolean {
    return this.noremapNow || this.replaying;
  }

  get insert(): InsertPrimitives {
    return this.fed ? this.view.insertFed : this.view.insert;
  }

  /**
   * Where an insert's undo step ends, as in stock Neovim. Typed by the
   * person: at Monaco's typing stops (`insert`), at a key that edits
   * (CTRL-W, CTRL-U, a paste) and at one that moves the cursor. Keys that
   * run as if typed (a macro, `:normal`) have the edits' alone: CTRL-W and
   * CTRL-U are default mappings there that end the step first. Keys read
   * without mappings have none.
   */
  breakUndo(by: BreaksUndo): void {
    if (by === "edit" ? this.bare : this.fed) return;
    // Not `undoStop`: a macro and `:normal` keep one step but for this.
    this.buffer.pushStackElement();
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
      this.cursorSet = clampSet(this.buffer, this.cursorSet, "normal");
      const then = this.oneCommandThen;
      this.oneCommandThen = [];
      if (then.length > 0) {
        // Fed: a macro being recorded has the key that asked for them.
        this.feeding++;
        try {
          for (const [index, key] of then.entries()) {
            this.processKey(key);
            if (this.suspendAt(then, index)) break;
          }
        } finally {
          this.feeding--;
        }
      }
      return;
    }
    if (interrupted) this.oneCommandDone();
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
    // The insert `i_CTRL-O` interrupted (`<C-o>o`, `<C-o>cw`) ends for the
    // one its command begins: one `<Esc>` leaves insert mode.
    if (this.oneCommand !== undefined) {
      this.oneCommand = undefined;
      this.session = undefined;
    }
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
    this.emit({ type: "insertStart", opened: beforeEach !== undefined });
  }

  stepFrom<T>(cursors: CursorSet, f: () => T): T {
    const version = this.buffer.getAlternativeVersionId();
    try {
      return f();
    } finally {
      // Higher: text of its own (an undo goes back to a lower one).
      if (this.buffer.getAlternativeVersionId() > version)
        this.shared.stepsFrom(this.buffer.id).set(version, placesOf(cursors));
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

  /** What only an insert session does (`what`), asked of the engine elsewhere, is a defect of who asked. */
  private mustInsert(what: string): void {
    if (!this.session || !isTyping(this.modeNow))
      throw new Error(`engine: ${what} outside insert mode`);
  }

  logAs(items: readonly InsertLogItem[]): void {
    this.mustInsert("logAs");
    this.loggedAs = items;
  }

  restartInsert(): void {
    this.mustInsert("restartInsert");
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
    const begins = this.modeNow === "replace" ? replaceMode : insertBefore;
    session.command = {
      kind: "action",
      id: begins.id,
      chars: [],
      keys: begins.keys.map(keyNotation),
    };
    session.log = [];
    session.options = { ...session.options, count: undefined };
    session.restarted = true;
  }

  oneNormalCommand(then: readonly Key[] = []): void {
    this.mustInsert("oneNormalCommand");
    this.oneCommandAsked = true;
    this.oneCommandThen = then;
  }

  /** `i_CTRL-O`'s one command is over once the mode is normal again: back to the insert, where there is one. */
  private oneCommandDone(): void {
    if (this.oneCommand !== undefined && this.modeNow === "normal")
      this.backToInsert();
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
    this.cursorSet = clampSet(this.buffer, { ...set, cursors }, back);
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
    if (isTyping(this.modeNow))
      this.view.showCursors(this.cursorSet, this.modeNow);
  }

  undoStop(): void {
    if (this.noUndoStops > 0) return;
    this.buffer.pushStackElement();
    // What `stepFrom` kept for this version was of a step now undone for good.
    this.shared
      .stepsFrom(this.buffer.id)
      .delete(this.buffer.getAlternativeVersionId());
  }

  oneUndoStep<T>(f: () => T): T {
    return this.stepFrom(this.cursorSet, () => {
      this.undoStop();
      this.noUndoStops++;
      try {
        return f();
      } finally {
        this.noUndoStops--;
        this.undoStop();
      }
    });
  }

  undo(count: number): number {
    return this.history(count, true);
  }

  redo(count: number): number {
    return this.history(count, false);
  }

  private history(count: number, undoing: boolean): number {
    let done = 0;
    for (; done < count; done++) {
      const places = undoing ? this.buffer.undo() : this.buffer.redo();
      if (!places) break;
      const started =
        undoing &&
        this.shared
          .stepsFrom(this.buffer.id)
          .get(this.buffer.getAlternativeVersionId());
      this.cursorSet = clampSet(
        this.buffer,
        this.placesToSet(started || places),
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
      this.messageNow = errorMessage(
        coded("E223", "マッピングが再帰しています"),
      );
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
          if (takesNoKeys(there)) {
            this.messageNow = errorMessage(there.error);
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
            this.failedNow = false;
            const command = this.take(submitLine(this.parser, text));
            if (command) this.run(command);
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

  pressAction(binding: BoundTo, count: number | undefined): Outcome {
    this.failedNow = false;
    const { command } = this.press(
      count === undefined ? this.parser : { ...this.parser, count },
      binding,
      [],
    );
    // Run from the line, its keys are the line's (`runningKeys`).
    if (command) this.run({ ...command, keys: this.runningKeys });
    return { failed: this.failedNow };
  }

  /** `binding`, asked for with no key looked up, from `state`; the parser goes on from it. */
  private press(
    state: ParserState,
    binding: BoundTo,
    keys: readonly Key[],
  ): StepResult {
    const result = press(
      state,
      binding,
      keys,
      keymapMode(this.modeNow),
      this.keymap,
      this.lookupContext(),
    );
    this.parser = result.state;
    return result;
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
        this.insert.type(item.commit);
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
    this.cursorSet = clampSet(this.buffer, moved, this.modeNow);
    this.undoStop();
  }

  /** `<Esc>`: one thing at a time. */
  private escape(): void {
    if (isPending(this.parser)) {
      this.drop();
      this.oneCommandDone();
      return;
    }
    const mode = this.modeNow;
    if (this.oneCommand !== undefined) {
      if (isVisual(mode)) this.setMode("escape");
      this.backToInsert();
      return;
    }
    if (isTyping(mode)) {
      // Leave insert mode as Vim does: the cursor one grapheme left.
      this.leaveInsert();
      return;
    }
    if (isVisual(mode)) {
      this.setMode("escape");
      return;
    }
    if (this.cursorSet.cursors.length > 1) {
      const primary = primaryOf(this.cursorSet);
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
        this.cursorSet = clampSet(
          this.buffer,
          collapse(this.cursorSet),
          "normal",
        );
      });
      attempt(() => this.buffer.pushStackElement());
      attempt(() => this.show());
      this.messageNow = errorMessage(uncoded(failureText(error)));
      // What was typed meanwhile goes with the command (it may have thrown
      // in its answer, the wait already over), unless another engine waits.
      if (this.shared.wait === undefined) this.dropHeld();
      if (failures.length === 1) throw error;
      throw new AggregateError(
        failures,
        "engine: a command threw, and so did putting the engine back to normal mode",
      );
    }
  }

  /** Tell the view the cursors and whether its input is editable. */
  private show(): void {
    this.view.setInputEditable(this.typesText);
    this.view.showCursors(this.cursorSet, this.modeNow);
    const primary = primaryOf(this.cursorSet);
    this.view.reveal(primary.head, this.arriving ? "place" : "minimal");
    this.arriving = false;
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
