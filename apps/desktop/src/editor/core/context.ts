/**
 * What a feature file may use (`docs/editor.md` "The registries"). Frozen
 * by F4, with what F5 (insert sessions, undo, `.`), F6 (registers) and F8
 * (`ChangeContext.session`, the session port) add.
 *
 * Every registry entry runs with one of these contexts, made for one
 * command by the executor (`execute.ts`):
 *
 * - `CommandContext`: what every command has. It reads; it never edits.
 * - `MotionContext`, `TextObjectContext`: for motions and text objects.
 * - `ChangeContext`: for operators and actions, the only context that edits.
 *   Edits are collected and applied at the end of the command as one batch
 *   (one `pushEditOperations`, one undo step), every range in the
 *   coordinates before the command; the cursors after are placed in those
 *   coordinates too, or computed from the text after (`AfterEdits`).
 * - `InsertContext`: for insert and replace mode's keys.
 * - `ExContext`: for ex commands.
 * - `HookContext`: for hooks (`defineHook`).
 *
 * A feature never reaches past these: no engine, no Monaco, no page.
 */

import type { Schema } from "../../model/schema";
import type { EditorSettingKey } from "../../model/editorSettings";
import type { SettingSource } from "../../model/settingCommands";
import type { SettingScope } from "../../model/settingLayers";
import type { Lines } from "./buffer";
import type {
  CompletionMenu,
  Diagnostic,
  FileRef,
  SignaturePopup,
  InlineSuggestions,
  Language,
  Floats,
  SymbolPicker,
  Prompts,
  LanguageFeatures,
  WorkspaceEdits,
} from "./languageFeatures";
import type { Gravity } from "./cursors";
import type { Forced, ObjectKind } from "./parser";
import type { JumpLocation, Pending } from "./pending";
import type {
  BufferId,
  Cursor,
  CursorSet,
  Key,
  Mode,
  Pos,
  Range,
  RegisterValue,
} from "./types";
import type { Registers } from "./registers";
import type { InsertLogItem } from "./repeat";
import type { HighlightKind, InsertPrimitives, WindowView } from "./view";
import type { WindowGeometry } from "../session/host";
import type { Direction } from "../session/layout";
import type { Session, Step, WindowId } from "../session/model";

// ---- reading ------------------------------------------------------------------

/**
 * The window as a command sees it: the geometry (`View`), scrolling, reveal
 * and highlights. Drawing the cursors, the input switch and the insert
 * primitives are the engine's (`InsertContext.insert` for insert mode).
 */
export type ScreenView = Omit<
  WindowView,
  "showCursors" | "insert" | "setInputEditable"
>;

/** The buffer as a command reads it: `TextBuffer`'s reading half. */
export interface TextLines extends Lines {
  readonly id: BufferId;
  getLineCount(): number;
  getLineContent(lineNumber: number): string;
  /** The line's length plus one. */
  getLineMaxColumn(lineNumber: number): number;
  getValueInRange(range: Range): string;
  getValue(): string;
  getEOL(): "\n" | "\r\n";
  getVersionId(): number;
}

// ---- options and state -----------------------------------------------------------

export type OptionValue = boolean | number | string;

/**
 * An option, as `defineOption` returns it: pass it to `ctx.option` to read
 * the value, typed. (`:set` reaches options by name, `ExContext`.)
 */
export interface OptionRef<T extends OptionValue> {
  readonly kind: "option";
  readonly name: EditorSettingKey;
  /** Only here for the type: never read. */
  readonly __type?: T;
}

/** An option as `:set` sees it (`OptionsPort`): the entry's own fields. */
/** A setting as `:set` sees it (`OptionsPort`): its declaration. */
export interface OptionInfo {
  readonly name: string;
  readonly default: OptionValue;
  readonly schema: Schema;
  readonly scopes: readonly SettingScope[];
  readonly description: string;
}

/**
 * The settings by key (`ExContext.options`), for `:set` and its kind: a
 * feature reads its own with `ctx.option(ref)`. Values are the current
 * buffer's and window's, by the one resolver (`OptionStore`).
 */
export interface OptionsPort {
  /** The setting a key is, or `undefined`. */
  find(name: string): OptionInfo | undefined;
  /** Every setting, in definition order. */
  list(): readonly OptionInfo[];
  /** The value in effect, where it comes from, and the buffer's language for a language source. */
  resolve(name: string): {
    readonly value: OptionValue;
    readonly source: SettingSource;
    readonly language?: string;
  };
  /**
   * Set it at a scope it admits, or drop the value there (`undefined`):
   * why not, or `undefined`. A global value, and a value for the buffer's
   * language, is the run-time one, told to main (every page and the shell
   * share it).
   */
  set(
    name: string,
    value: OptionValue | undefined,
    scope: SettingScope,
  ): string | undefined;
  /**
   * Write the setting's file as the Settings window does (`undefined`:
   * remove the key), its plain key or, at `language`, the current buffer's
   * language section, dropping the run-time value there: settled once main
   * has written it, rejected with why not.
   */
  persist(
    name: string,
    value: OptionValue | undefined,
    scope: "global" | "language",
  ): Promise<void>;
}

/**
 * A piece of state a feature keeps between commands (the last `f` for `;`,
 * the last search, marks), as `defineState` returns it. `"engine"` state is
 * one for the editor session; `"buffer"` state is one per buffer.
 */
export interface StateRef<T> {
  readonly kind: "state";
  readonly id: string;
  readonly scope: "engine" | "buffer";
  readonly init: () => T;
}

// ---- results of motions and text objects ----------------------------------------

/** How an operator treats the text a motion moves over (`:help exclusive`). */
export type MotionType = "exclusive" | "inclusive" | "linewise";

/** What a motion may answer instead of a bare position. */
export interface MotionResult {
  readonly pos: Pos;
  /** This time's type, when it is not the entry's (`/foo/e` is inclusive). */
  readonly type?: MotionType;
  /** This time's curswant, when it is not what the entry's `wantX` says. */
  readonly wantX?: number | "eol";
  /**
   * It stopped short of its count (Vim moves as far as it can, then beeps:
   * `5w` near the end of the buffer, `99gj`): the cursor goes to `pos`, and
   * the motion counts as failed at this cursor (the command fails if it
   * failed at every cursor; a macro stops). After an operator a partial
   * result gives no target, as Vim's beep cancels the operator; a motion
   * whose operator goes on in Vim (`dw` at the end) returns a plain result.
   */
  readonly partial?: boolean;
  /**
   * An exclusive motion whose end at column 1 is not moved back to the
   * line above (`:help exclusive-linewise` does not apply): `d<BS>` at a
   * line start deletes the line break before it (Vim's `CA_NO_ADJ_OP_END`).
   */
  readonly noExclusiveAdjust?: boolean;
  /**
   * `pos` is in this other buffer (a file mark, `` `A ``): the executor
   * records the jump, then has the window show that buffer through the
   * session (`ChangeContext.session`), its cursor at `pos`, which is not
   * clamped here. Only from an `absolute` motion in normal mode with no
   * operator (Vim's `getmark(changefile)`); otherwise the executor throws:
   * a motion answers E20 there itself, as Vim does.
   */
  readonly buffer?: BufferId;
  /**
   * The motion's answer comes later (`gd` with a language server): the
   * executor waits for it as `ChangeContext.awaitResult` does (keys held,
   * `<C-c>`, the deadline `DEADLINE_MS.short`), then jumps there with one
   * cursor: the jump list, and the session's `jumpToBuffer` for another
   * buffer or file. `pos` and the other fields are not read. Only with no
   * operator and outside visual mode (the executor throws otherwise: the
   * motion answers there itself, as `gd` searches text); when several
   * cursors defer, the primary's is waited for and the rest cancelled.
   */
  readonly defer?: Pending<JumpLocation>;
}

/**
 * A stretch of text: characters (`range` end exclusive, as Monaco's; it may
 * cover line ends), whole lines (`startLine`..`endLine`, inclusive), or a
 * block (one range per line, from `startLine` to `endLine`).
 */
export type TypedRange =
  | { readonly type: "char"; readonly range: Range }
  | {
      readonly type: "line";
      readonly startLine: number;
      readonly endLine: number;
      /**
       * A characterwise text object that spans whole lines (`i{`), which `d`
       * takes as lines but `c` as characters: no indent is kept (Vim's
       * `op_delete` makes only a delete linewise).
       */
      readonly charwise?: true;
    }
  | {
      readonly type: "block";
      readonly startLine: number;
      readonly endLine: number;
      /** One range per line, `startLine` first; empty where a line is too short. */
      readonly ranges: readonly Range[];
      /** The block goes to the end of every line (`$`). */
      readonly toEol: boolean;
    };

/** What an operator acts on at one cursor (or several merged cursors). */
export type OperatorTarget = TypedRange & {
  /** The index in `ctx.cursors.cursors` of the cursor it came from (the first, when merged). */
  readonly cursor: number;
  /** The motion that made it (its id), if a motion did: `cw`, `d`'s linewise rule. */
  readonly motion?: string;
  /** `v` `V` `<C-v>` typed before its motion or text object (`dvj`, `dvip`). */
  readonly forced?: Forced;
  /** Its motion is `numbered` (`defineMotion`): a delete of it goes to `"1`. */
  readonly numbered?: boolean;
  /** The target was the visual selection, or is its amount again (`.` after a visual operator). */
  readonly visual?: boolean;
  /**
   * The operator's own keys again (`dd`, `yss`): `count` lines from the
   * cursor's. A linewise motion or text object (`dj`, `ysip`) gives the
   * same shape without it; vim-surround's `yss` takes them characterwise, from `^` to `g_`.
   */
  readonly doubled?: boolean;
};

// ---- the contexts ----------------------------------------------------------------

export interface CommandContext {
  readonly buffer: TextLines;
  readonly view: ScreenView;
  /** The mode the command started in. */
  readonly mode: Mode;
  /** The cursors the command started with, in order (`ctx.cursors.primary`). */
  readonly cursors: CursorSet;
  /** The count typed, or `undefined` when none was (`G` vs `3G`). */
  readonly count: number | undefined;
  /** `"x`, when given. */
  readonly register: string | undefined;
  /** The command's character arguments (`f,` gives `[","]`; `r<CR>` gives `["\r"]`). */
  readonly chars: readonly string[];
  /** The command line typed for it (`:2`, `/foo`), when it takes one. */
  readonly line: string | undefined;
  /** An option's value (in this buffer, for a buffer option). */
  option<T extends OptionValue>(ref: OptionRef<T>): T;
  get<T>(ref: StateRef<T>): T;
  set<T>(ref: StateRef<T>, value: T): void;
  /** Show a message. */
  message(text: string): void;
  /**
   * Show a command's output, `title` the command (`:ls`, `:lsp info`):
   * more than one line is that command's read-only output buffer in a
   * split, the focus left where it is (`docs/editor.md` "Command
   * output"); one line is the message line.
   */
  output(text: string, title: string): void;
  /** Show an error (`E…: …`) and fail the command. */
  error(text: string): void;
  /** Fail the command with no message (Vim's beep): a macro stops, `.` records nothing. */
  fail(): void;

  // ---- the buffer's language (`languageFeatures.ts`) ----
  /**
   * The buffer's language: `editor.language` and its comment strings, from
   * Monaco's language configuration (`monaco/languageConfig.ts`).
   */
  readonly language: Language;
  /** What the buffer's language servers offer; none without a server. */
  readonly features: LanguageFeatures;
  /** The page's float (`K`'s hover, diagnostics, signature help). */
  readonly floats: Floats;
  /** The page's picker of symbols (`gO`). */
  readonly symbols: SymbolPicker;
  /** DevHub's quick pick (`grn`'s name, `gra`'s actions). */
  readonly prompts: Prompts;
}

export interface MotionContext extends CommandContext {
  /** The operator waiting for this motion, or `undefined` for a plain move (`dw` vs `w`). */
  readonly operator: string | undefined;
  /** `v` `V` `<C-v>` typed before the motion (`dvj`). */
  readonly forced: Forced | undefined;
}

export interface TextObjectContext extends MotionContext {
  readonly objectKind: ObjectKind;
}

/**
 * Where a cursor goes after the change: a position, or a head and an anchor
 * (with a curswant, or measured from where it lands), in the coordinates
 * before the change; or a line and a curswant x (`dd` keeps the column,
 * 'nostartofline'), the column found on the line's first row once the view
 * has the text after. A function of the text after (`Placement`) answers in
 * the coordinates after.
 */
export type Place =
  | Pos
  | {
      readonly head: Pos;
      readonly anchor: Pos;
      readonly wantX?: number | "eol";
    }
  | { readonly lineNumber: number; readonly x: number | "eol" };
export type Placement = Place | ((after: AfterEdits) => Place);

/** The text after the change, for placing cursors there. */
export interface AfterEdits {
  readonly buffer: TextLines;
  /** Where an edit's new text is now (end exclusive). */
  rangeOf(edit: EditRef): Range;
  /** Where a position before the change is now. */
  map(p: Pos, gravity?: Gravity): Pos;
}

/** One edit of the change, to ask where its text went (`AfterEdits.rangeOf`). */
export interface EditRef {
  readonly index: number;
}

/** How insert mode was entered. */
export interface InsertOptions {
  /** Replace mode (`R`) rather than insert mode. */
  readonly replace?: boolean;
  /**
   * The count: when insert mode ends, what was typed is typed count−1 times
   * more, in the same undo step (`3ix<Esc>`).
   */
  readonly count?: number;
  /**
   * Once as the insert begins (`repetition` 0, at `.` too), and again
   * before each of the count's repetitions (1, 2, …): `o` opens its line
   * here, through Monaco's newline; `O` opens its line above at 0, and a
   * repetition is a newline after the text typed (Vim's). Not logged, so `.`
   * and the count do it again themselves. Its edits and placements are
   * applied and given to the view before the insert types on.
   */
  readonly beforeEach?: (ctx: InsertContext, repetition: number) => void;
}

export interface ChangeContext extends MotionContext {
  /** The registers (`registers.ts`): yanks and deletes into `ctx.register`, puts from it. */
  readonly registers: Registers;
  /**
   * Replace `range` (in the coordinates before the command) with `text`. The
   * edits of one command are applied together when it returns, so they may
   * not overlap (touching is fine: two inserts at one place land in order).
   */
  edit(range: Range, text: string): EditRef;
  /** Where cursor `index` (of `ctx.cursors`) goes. Unplaced cursors are mapped through the edits. */
  placeCursor(index: number, at: Placement): void;
  /** All the cursors after the change, replacing the set (`primary` indexes `places`). */
  placeCursors(places: readonly Placement[], primary: number): void;
  /**
   * The cursors as they are now: after the `runEx` and `feedKeys` of this
   * command (`:g` after its commands), before its own edits and placements
   * not applied yet. `cursors` is what the command started with.
   */
  readonly cursorsNow: CursorSet;
  /**
   * Ask for one key (`:s///c`): the page shows `question` (UI, not a
   * Vim prompt) until one of its answers is typed; other keys are
   * dropped. `answer` then runs as a command of its own (on the text and
   * cursors as they are then: `ctx` is its context), and may ask again.
   * The command and every answer are one undo step. False, and nothing is
   * asked, when keys are fed or `.` replays (`:normal`, a macro); the
   * command should fail then. A command that asks must end its line: more
   * commands after it, or a command running it (`:g`), take the question
   * back with an error.
   */
  ask(question: Question, answer: (ctx: ExContext, key: Key) => void): boolean;
  /**
   * Wait for `pending` (`docs/editor-extensions.md` "Async results"): `then`
   * runs with its answer as a command of its own (on the text and cursors
   * as they are then: `ctx` is its context), its edits in this command's
   * undo step; it may wait again. Meanwhile keys typed are held and given
   * after `then`, `<C-c>` cancels ("Interrupted"), and missing `deadlineMs`
   * (`DEADLINE_MS`) fails it, saying who did not answer what. `"person"`:
   * the wait is for the person's choice (a quick pick, a name typed): no
   * deadline and no busy status. `ignoreChanges`: the answer does not
   * depend on the text (`workspace/executeCommand`'s, during which the
   * server's own edits arrive), so the buffer changing meanwhile does not
   * fail the command. The command
   * fails, `then` is not called and what was typed is dropped (said) on
   * any failure: an error of the server's (in its words), the buffer's text
   * moving meanwhile (a reload), a cancel. Fed keys and `.` wait too, and go
   * on after `then` (a macro's rest). False, with `CANNOT_WAIT` and
   * `pending` cancelled, in an ex line's middle: under `:g` or `:normal`, or
   * from a command that already waits; an ex command with more commands
   * after it on its line has its wait taken back with the same error.
   */
  awaitResult<T>(
    pending: Pending<T>,
    then: (ctx: ExContext, value: T) => void,
    options: {
      readonly deadlineMs: number | "person";
      readonly ignoreChanges?: boolean;
    },
  ): boolean;
  /**
   * The page's edit applier: a language server's `WorkspaceEdit`
   * applied with this command's buffer as `here`
   * (`ctx.edits.apply(edit, ctx)`); default: refused.
   */
  readonly edits: WorkspaceEdits;
  /** The command is a jump: the jump hooks hear where the primary was (`''`, the jump list). */
  markJump(): void;
  /**
   * Jump to `to` as a deferred motion does (`MotionResult.defer`): one
   * cursor there, in this buffer or in the buffer of its file (opened when
   * the session has none), the jump list told. A container file opens as
   * one: its buffer is `on: "toolchain"`.
   */
  jumpTo(to: JumpLocation): void;
  /**
   * The buffer may be changed: false for a read-only one (the session's
   * `readOnly`: a file that could not be read, a result list). Its edits,
   * insert mode, undo and redo are refused with `E21` (`MODIFIABLE_OFF`).
   */
  readonly modifiable: boolean;
  /** The options by name, for `:set`. */
  readonly options: OptionsPort;
  /**
   * Run an ex command line (`:` itself, `@:`, `<D-s>`), as one more step of
   * this command: every command of it (`|`) in one undo step. False when
   * it failed (an error, a beep), where the line stopped; the command fails
   * with it.
   */
  runEx(line: string): boolean;
  /** Enter a visual mode, or leave one for normal mode. */
  enterMode(mode: "normal" | "visual" | "visualLine" | "visualBlock"): void;
  /** Enter insert (or replace) mode at the cursors after the change. */
  startInsert(options?: InsertOptions): void;
  /**
   * Undo `count` steps (`u`); how many there were. Each puts back the
   * cursors its change started from. Not with edits of this command's own.
   */
  undo(count: number): number;
  /** Redo `count` steps (`CTRL-R`); how many there were. */
  redo(count: number): number;
  /**
   * `.`: the last change again at every cursor, with `count` in place of its
   * own when given. False when there is none, or it failed.
   */
  repeatLast(count: number | undefined): boolean;
  /**
   * Keys as if typed, after what this command did so far (a macro's `@q`,
   * `:normal`): false when a command among them failed, where they stop.
   * `oneUndoStep` makes everything they change one undo step.
   */
  feedKeys(
    keys: readonly Key[],
    options?: {
      readonly oneUndoStep?: boolean;
      /** Looked up in DevHub's defaults alone (`engine.ts` `FeedOptions`). */
      readonly noremap?: boolean;
    },
  ): boolean;
  /** The register a macro is being recorded into (`q`), or `undefined`. */
  readonly recording: string | undefined;
  startRecording(register: string): void;
  /** The keys typed since `startRecording`, without this command's own. */
  stopRecording(): readonly Key[];
  /**
   * The editor's buffers, windows and tab pages (`editor/session/`), for
   * `CTRL-W`, `gt`, `CTRL-^`, `:sp`, `:b`, the pickers. A command runs in
   * the session's current window. Without a session (`createEngine`'s
   * `session`) reading this throws.
   */
  readonly session: SessionPort;
}

/** The session as a command reaches it (`ChangeContext.session`). */
export interface SessionPort {
  /** The session now. */
  readonly state: Session;
  /** The window the command runs in: the session's current one. */
  readonly window: WindowId;
  /**
   * Carry out an operation's step: the page takes its session and effects
   * (another window may be current after; the page gives it the keys from
   * the next one on). Its error fails the command as `error` does, a beep
   * as `fail` does, a message is shown. False when it failed.
   */
  apply(step: Step): boolean;
  /** Where the windows are laid and the size of their text, now (`SessionHost.geometry`). */
  geometry(): WindowGeometry;
  /**
   * No window is that way (`CTRL-W h j k l`): whether the page has
   * something past the edge that takes the focus once the command is done
   * (`SessionHost.pastEdge`: the file tree on the left).
   */
  pastEdge(direction: Direction): boolean;
}

export interface InsertContext extends CommandContext {
  /** The registers (`i_CTRL-R`). */
  readonly registers: Registers;
  /** Monaco's typing at every cursor (`view.ts`). */
  readonly insert: InsertPrimitives;
  /** Edits of the engine's own at the cursors (replace mode, `CTRL-W`), as `ChangeContext.edit`. */
  edit(range: Range, text: string): EditRef;
  placeCursor(index: number, at: Placement): void;
  /** All the cursors, replacing the set (the insert's cursor keys), as `ChangeContext.placeCursors`. */
  placeCursors(places: readonly Placement[], primary: number): void;
  /** Close the undo step here and start another (`i_CTRL-W`, `i_CTRL-U`). */
  breakUndo(): void;
  /**
   * `i_CTRL-O`: normal mode for one command, then back to this insert (or
   * replace) mode, the same insert going on; `<Esc>` before the command is
   * complete goes back too. The keys of that command are not in the insert
   * log. `then`: keys taken as typed in that normal mode at once, as if
   * after `CTRL-O` (the GUI keys of insert mode: `<D-s>` is `<C-o><D-s>`).
   */
  oneNormalCommand(then?: readonly Key[]): void;
  /** As `ChangeContext.modifiable`. */
  readonly modifiable: boolean;
  /** Monaco's undo inside insert mode (`<D-z>`): how many steps there were. */
  undo(count: number): number;
  redo(count: number): number;
  /** What the last insert typed (`i_CTRL-A`, `".`), or `undefined` before any. */
  readonly lastInserted: string | undefined;

  // ---- what is shown over the text (`languageFeatures.ts`) ----
  /**
   * The ghost text (`<Tab>` accepts it when shown). Never shown while keys
   * are fed or `.` replays: a macro and `.` type what they recorded.
   */
  readonly inline: InlineSuggestions;
  /** The completion menu (`<C-y>`, `<C-e>`); never visible while keys are fed, as `inline`. */
  readonly menu: CompletionMenu;
  /** The signature help (`<C-s>`); never shown while keys are fed, as `inline`. */
  readonly signature: SignaturePopup;
  /**
   * This command's keys go into the insert log as `items` instead (`.` and
   * `".` replay those): an accepted item as the text it typed, a key that
   * only moved the menu as nothing.
   */
  logAs(items: readonly InsertLogItem[]): void;
  /**
   * A cursor key moved the cursors (`i_<Left>`, Vim's start_arrow): the
   * insert starts again after this command, as `i` (`R`) with no count, so
   * `.` repeats only what is typed from here and undo has a step here
   * (`breakUndo` is the command's).
   */
  restartInsert(): void;
}

/** Vim's error for a change to a buffer that is not modifiable (`ChangeContext.modifiable`). */
export const MODIFIABLE_OFF = "E21: 読み取り専用のため変更できません";

/** What a command asks (`ChangeContext.ask`). */
export interface Question {
  /** The question, in words (`Replace with`). */
  readonly text: string;
  /** Text of the buffer's quoted in it, drawn monospace after `text` (the replacement). */
  readonly quoted?: string;
  /**
   * What it asks about (`:s///c`'s match), where it is once the command
   * that asks is done: the page highlights it.
   */
  readonly range?: Range;
  /**
   * The keys that answer it, in the order shown, each with what it does
   * (`y`: "Yes"). A `hidden` one is taken but not shown (`<Esc>` as `q`).
   */
  readonly answers: readonly {
    readonly key: Key;
    readonly label: string;
    readonly hidden?: boolean;
  }[];
}

/** One command of an ex command line, parsed and resolved (`ex/dispatch.ts`). */
export interface ExCommand {
  /** The full name of the command's entry (`""` for a line that is only a range: `:5`). */
  readonly name: string;
  readonly bang: boolean;
  /**
   * `:machine` came before it (`ExSpec.machine`): a shell command runs on
   * the Workspace's machine, not in its toolchain.
   */
  readonly machine?: boolean;
  /**
   * The argument as typed, after the name, `!`, the register and the count
   * and the blanks before it (to the `|` that ends the command, with `\|`
   * as `|`, for a command that `|` ends).
   */
  readonly args: string;
  /**
   * The line spans of the range typed, `start <= end`, sorted and none
   * overlapping (each line once), or `undefined` when no range was typed
   * (each command has its default: `exSpans` gives the two usual ones). A
   * range that names a line (`:3,7`, `%`, `'a`, `/pat/`) is one span; one
   * relative to the cursor (`.`, `+2`, `.,.+2` from `3:`) is one span per
   * cursor, and `'<,'>` one per selection of the last visual mode. A count
   * (`ExSpec.count`) is applied to them already. For an entry whose range
   * is a number (`ExSpec.range` `"number"`) they are the numbers typed, as
   * one span: `$` (and `%`'s end) is `Infinity`, `%` starts at 1, 0 stays.
   */
  readonly spans:
    | readonly { readonly start: number; readonly end: number }[]
    | undefined;
  /** The register named after the name (`ExSpec.register`). */
  readonly register?: string;
  /** The count typed after the name (`ExSpec.count`). */
  readonly count?: number;
}

/**
 * One command for the shell (E6): `sh -c command` in the Workspace's
 * toolchain (its container, else its machine), in its folder, with `stdin` (a filter's lines, `:w !`'s text).
 */
export interface ShellRequest {
  readonly command: string;
  readonly stdin?: string;
  /** `:machine`: run on the Workspace's machine; otherwise in its toolchain. */
  readonly machine?: true;
  /**
   * Where `%` put an absolute path of the machine into `command` (`start`
   * and `end` its offsets), for the toolchain to name in its own words.
   */
  readonly paths?: readonly ShellPath[];
}

export interface ShellPath {
  readonly start: number;
  readonly end: number;
}

/** What a command printed (stdout and stderr, as written) and how it ended. */
export interface ShellResult {
  readonly output: string;
  /** The exit code, or `null` when a signal ended it. */
  readonly code: number | null;
  readonly signal: string | null;
}

/** The host's answer: every request's result, or why there is none. */
export type ShellOutcome =
  | { readonly results: readonly ShellResult[] }
  | { readonly error: string };

/**
 * The shell as the editor's host gives it (`CreateEngine.shell`; the page's
 * is main's `main/editorHost/shell.ts`, the tests' a fake). `start` runs the
 * requests (at once, each its own process) and later calls `done` once,
 * never before `start` has returned; `cancel` stops them (CTRL-C), after
 * which the host may still call `done`, which is then ignored.
 */
export interface ShellHost {
  /** The Workspace's folder: the commands' cwd, and what `%` is relative to. */
  readonly cwd: string;
  /** The absolute path of the file of buffer `id`, or `undefined` (no name). */
  fileOf(id: BufferId): string | undefined;
  start(
    requests: readonly ShellRequest[],
    done: (outcome: ShellOutcome) => void,
  ): { cancel(): void };
}

/**
 * The Workspace's terminal as the editor's host gives it (`CreateEngine.terminal`;
 * the page's is main's `openContainerTerminal`, the tests' a fake).
 */
export interface TerminalHost {
  /**
   * `:terminal`: open a window of the Workspace's terminal running a shell
   * in its container. Rejects, in words, when it cannot (no container).
   */
  openInContainer(): Promise<void>;
}

/** One language server as `:lsp info` lists it: one per (name, root), or one not running. */
/**
 * One server as it stands for a buffer (`LspInfoView`): every server a
 * host is given, of the buffer's language or not.
 *
 * - `running`, `starting`, `stopping`: its instance for the buffer's root;
 * - `stopped`: by `:lsp stop`, or its Workspace inactive;
 * - `failed`: it could not start (its program not found, its folder not
 *   trusted, its package not installed), or died past the restart rule;
 * - `installing`: DevHub is installing its package;
 * - `off`: withheld from the buffer by its `enabled_by` setting, or by its
 *   extension (`serving: false`);
 * - `none`: not given the buffer: not for its language, no root
 *   (`root_required`), the buffer not a file a server can read, ...
 *
 * `reason` says why it is not serving the buffer, said where that is
 * decided (the host's `LspClient`, the page's `syncHosts`).
 */
export interface LspServerRow {
  readonly name: string;
  /** Which host runs it (`machine+toolchain`, `toolchain`, `ui`). */
  readonly host: string;
  /** Where it is declared: `settings`, or its extension's repository. */
  readonly from?: string;
  readonly state:
    | "running"
    | "starting"
    | "stopping"
    | "stopped"
    | "failed"
    | "installing"
    | "off"
    | "none";
  readonly reason?: string;
  readonly root?: string;
  readonly pid?: number;
  readonly documents?: number;
  readonly restarts?: number;
  /** It takes the buffer's language: the status item's servers are these. */
  readonly forLanguage: boolean;
  /** The notifications its part does not hear, each with why (`LspServerInfo.ignored`). */
  readonly ignored?: readonly {
    readonly method: string;
    readonly reason: string;
  }[];
}

/** `:lsp info`: the servers as they stand for one buffer, and what keeps others away. */
export interface LspInfoView {
  /** The buffer's name, as `:ls` says it. */
  readonly buffer: string;
  readonly language: string;
  readonly rows: readonly LspServerRow[];
  /**
   * What keeps servers away that would otherwise be rows: a host not
   * connected, the settings file refused, an extension's server not run.
   */
  readonly problems: readonly string[];
}

/**
 * The Workspace's language servers as the editor's host gives them
 * (`CreateEngine.lsp`; the page's is its hosts', `page/hosts.ts`): `:lsp`.
 * Each rejects, in words, when it cannot.
 */
export interface LspHost {
  /** The current buffer's view: what the page holds now, never asked. */
  info(): LspInfoView;
  /** The names restarted; `undefined`: every server. */
  restart(name: string | undefined): Promise<readonly string[]>;
  /** The names stopped; `undefined`: every server. */
  stop(name: string | undefined): Promise<readonly string[]>;
  /**
   * Show the LSP trace (`:lsp trace`): every server's, or `name`'s alone;
   * an unknown name is an error.
   */
  trace(name: string | undefined): Promise<void>;
  /**
   * Every file's diagnostics in the Workspace (`:diagnostics`): what its
   * language servers hold, open in the Editor or not, with the
   * extensions' (`editor.diagnostics`); each file's sorted, the files by
   * path.
   */
  diagnostics(): Promise<readonly FileDiagnostics[]>;
}

/** One file's diagnostics (`LspHost.diagnostics`). */
export interface FileDiagnostics {
  readonly file: FileRef;
  readonly diagnostics: readonly Diagnostic[];
}

/** What an ex command sees of the shell (`ExContext.shell`). */
export interface ExShell {
  readonly cwd: string;
  /** The current buffer's absolute path, or `undefined`. */
  readonly file: string | undefined;
  /**
   * Run `requests` and, when they have all ended, run `then` as one more
   * step of this command: a fresh context on the buffer as it is then, its
   * edits one undo step. The engine waits meanwhile (`Engine.waiting`:
   * keys are dropped, CTRL-C cancels). `then` is not called when the host
   * fails or the command is interrupted (the engine says so itself, and
   * nothing is changed), nor when the buffer changed while it ran (an
   * error). Not from fed keys or a macro (`:normal`, `@q`): an error then.
   */
  run(
    requests: readonly ShellRequest[],
    then: (ctx: ExContext, results: readonly ShellResult[]) => void,
  ): void;
}

export interface ExContext extends ChangeContext {
  readonly command: ExCommand;
  readonly shell: ExShell;
  /** The Workspace's terminal; reading it throws when the engine has no host. */
  readonly terminal: TerminalHost;
  /** The Workspace's language servers (`:lsp`); reading it throws when the engine has none. */
  readonly lsp: LspHost;
}

export interface HookContext {
  readonly buffer: TextLines;
  /** The window, to draw from the state (the search highlights after `inputDone`). */
  readonly view: ScreenView;
  readonly mode: Mode;
  readonly cursors: CursorSet;
  option<T extends OptionValue>(ref: OptionRef<T>): T;
  get<T>(ref: StateRef<T>): T;
  set<T>(ref: StateRef<T>, value: T): void;
  /** The buffer's language servers (`CommandContext.features`). */
  readonly features: LanguageFeatures;
  /** The window's completion menu as shown, even while keys are fed (`InsertContext.menu` reads hidden then). */
  readonly menu: CompletionMenu;
  /** The window's signature help as shown, even while keys are fed. */
  readonly signature: SignaturePopup;
  /** The window's ghost text as shown, even while keys are fed (a replay's move dismisses it). */
  readonly inline: InlineSuggestions;
}

/** What a hook hears (`defineHook`). */
export type HookEvent =
  /** A jump motion (`jump: true`) is about to move the primary from `from`. */
  | { readonly type: "jump"; readonly from: Pos }
  /** The buffer's text changed, by the engine or by Monaco's typing: in edit order. */
  | {
      readonly type: "bufferChange";
      readonly changes: readonly {
        readonly range: Range;
        readonly text: string;
      }[];
    }
  /**
   * The mode changed. `operator` is the id of the operator whose command
   * changed it (`vd` leaving visual mode, `vc` entering insert mode); none
   * for `<Esc>`, `v`, a click and every other cause (Vim keeps the amount
   * of the last *operated* selection for `{count}v` apart from `gv`'s).
   */
  | {
      readonly type: "mode";
      readonly from: Mode;
      readonly to: Mode;
      readonly operator?: string;
    }
  /**
   * The engine has handled one input (a key, an IME commit, a command
   * line, the cursors the view reported) without an error, a command or
   * none: a hook that draws from the state draws now (the search
   * highlights after `/foo<CR>`, `n`, an edit, `:set editor.highlight_search true`).
   */
  | {
      readonly type: "inputDone";
      /**
       * What the input typed in insert mode, when it was a person's
       * character key or IME commit (not fed, not a special key): what
       * `editor.completion.auto` opens the menu on.
       */
      readonly typed?: string;
    };

// re-exported for feature files, so they import from one place
export type {
  Cursor,
  CursorSet,
  Forced,
  HighlightKind,
  Key,
  Mode,
  ObjectKind,
  Pos,
  Range,
  RegisterValue,
  Registers,
};
