/**
 * What a feature file may use (`docs/editor.md` "The registries"): every entry
 * runs with one of these contexts, made for one command by the executor
 * (`run.ts`).
 *
 * A feature never reaches past these: no engine, no Monaco, no page.
 */

import type { EditorError, ErrorCode } from "../../model/vimErrors";
import type { ResolvedOption } from "./optionStore";
import type { FeedOptions } from "./engineCore";
import type { LineSpan } from "./lineSpans";
import type {
  ShellOutcome,
  ShellRequest,
  ShellResult,
} from "../../model/shellRequest";
import type {
  LspStanding,
  ServerDeclared,
} from "../../model/languageServerStanding";
import type { GitLines } from "./gitLines";
import type { EditorSettingKey } from "../../model/editorSettings";
import type {
  SettingValue,
  SettingDeclaration,
  SettingScope,
  FileScope,
} from "../../model/settingLayers";
import type { TextBuffer } from "./buffer";
import type { FileDiagnostics } from "../../model/languageRequests";
import type {
  CompletionMenu,
  SignaturePopup,
  InlineSuggestions,
  Language,
  Floats,
  PickerPort,
  Prompts,
  LanguageFeatures,
  WorkspaceEdits,
} from "./languageFeatures";
import type { Gravity } from "./cursors";
import type { Forced, ObjectKind } from "./parser";
import type { JumpLocation, PendingAnswer } from "./pending";
import type {
  Charwise,
  ModeChange,
  WantX,
  BufferId,
  Cursor,
  CursorSet,
  Key,
  Mode,
  Pos,
  Range,
  RegisterValue,
  TextEdit,
  VisualMode,
  CursorPlace,
} from "./types";
import type { Registers } from "./registers";
import type { InsertLogItem } from "./repeat";
import type { HighlightKind, InsertPrimitives, WindowView } from "./view";
import type { Session, SessionStep } from "../session/model";
import type { PageId } from "../../model/ids";
import type { TreeTabs } from "../session/treeTabs";
import { type Amount } from "./types";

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

export type TextLines = Pick<
  TextBuffer,
  | "id"
  | "getLineCount"
  | "getLineContent"
  | "getLineMaxColumn"
  | "getValueInRange"
  | "getValue"
  | "getEOL"
  | "getVersionId"
>;

// ---- options and state -----------------------------------------------------------

export interface OptionRef<T extends SettingValue> {
  readonly kind: "option";
  readonly key: EditorSettingKey;
  /** Only here for the type: never read. */
  readonly __type?: T;
}

/**
 * The settings by key (`ExContext.options`), for `:set` and its kind: a feature
 * reads its own with `ctx.option(ref)`. Values are the current buffer's and
 * window's.
 */
export interface OptionsPort {
  find(name: string): SettingDeclaration | undefined;
  list(): readonly SettingDeclaration[];
  /** The value in effect, where it comes from, and the buffer's language for a language source. */
  resolve(name: string): ResolvedOption;
  /**
   * Set it at a scope it admits, or drop the value there (`undefined`):
   * why not, or `undefined`. A global value, and a value for the buffer's
   * language, is this run's, asked of main, whose it is for every page,
   * and in effect here at once.
   */
  set(
    name: string,
    value: SettingValue | undefined,
    scope: SettingScope,
  ): string | undefined;
  /**
   * Write the setting's file (`--persist`, `ipc/editor.ts`), dropping the
   * run-time value there: settled once main has written it, rejected with why
   * not.
   */
  persist(
    name: string,
    value: SettingValue | undefined,
    scope: FileScope,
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
export type MotionType = Charwise | "linewise";

export interface MotionResult {
  readonly pos: Pos;
  /** This time's type, when it is not the entry's (`/foo/e` is inclusive). */
  readonly type?: MotionType;
  /** This time's curswant, when it is not what the entry's `wantX` says. */
  readonly wantX?: WantX;
  /**
   * It stopped short of its count (Vim moves as far as it can, then beeps: `5w`
   * near the end of the buffer, `99gj`): the cursor goes to `pos`, and the
   * motion counts as failed at this cursor. After an operator a partial result
   * gives no target, as Vim's beep cancels the operator; a motion whose
   * operator goes on in Vim (`dw` at the end) returns a plain result.
   */
  readonly partial?: boolean;
  /**
   * An exclusive motion whose end at column 1 is not moved back to the
   * line above (`:help exclusive-linewise` does not apply): `d<BS>` at a
   * line start deletes the line break before it (Vim's `CA_NO_ADJ_OP_END`).
   */
  readonly noExclusiveAdjust?: boolean;
  /**
   * `pos` is in this other buffer (a file mark, `` `A ``; `docs/editor.md`
   * "Marks, jumps, macros"), and is not clamped here. Only from an `absolute`
   * motion in normal mode with no operator; otherwise the executor throws: a
   * motion answers E20 there itself.
   */
  readonly bufferId?: BufferId;
  /**
   * The motion's answer comes later (`docs/language-servers.md` "Async
   * results"); the other fields are not read.
   */
  readonly defer?: PendingAnswer<JumpLocation>;
}

/**
 * A stretch of text: characters (`range` end exclusive, as Monaco's; it may
 * cover line ends), whole lines, or a block (one range for each of its
 * lines).
 */
export type TypedRange =
  | { readonly type: "char"; readonly range: Range }
  | { readonly type: "line"; readonly lines: LineSpan }
  | {
      readonly type: "block";
      readonly lines: LineSpan;
      /** One range per line, the first line's first; empty where a line is too short. */
      readonly ranges: readonly Range[];
      /** The block goes to the end of every line (`$`). */
      readonly toEol: boolean;
    };

export type OperatorTarget = TypedRange & {
  /** The index in `ctx.cursors.cursors` of the cursor it came from (the first, when merged). */
  readonly cursor: number;
  /**
   * Where the cursor stands at its start. The lines of a motion have the
   * column of the cursor or of the motion's landing, whichever is first
   * (`gUk`), and a doubled operator's motion lands on the last line's first
   * non-blank (`gUU`); a selection of lines the cursor did not go up in
   * (`VU`) and a text object (`yip`) have column 1.
   */
  readonly start: Pos;
  /** The motion that made it (its id), if a motion did: `cw`, `d`'s linewise rule. */
  readonly motion?: string;
  /** `v` `V` `<C-v>` typed before its motion or text object (`dvj`, `dvip`). */
  readonly forced?: Forced;
  readonly numbered?: boolean;
  /** The target was the visual selection, or is its amount again (`.` after a visual operator). */
  readonly visual?: boolean;
  /**
   * The operator's own keys again (`dd`, `yss`): `count` lines from the
   * cursor's.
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
  option<T extends SettingValue>(ref: OptionRef<T>): T;
  get<T>(ref: StateRef<T>): T;
  set<T>(ref: StateRef<T>, value: T): void;
  /** Show a message; `code`: the error it is all the same (`saysError`). */
  message(text: string, code?: ErrorCode): void;
  /**
   * Show a command's output, `title` the command (`:ls`, `:lsp info`;
   * `docs/editor.md` "Command output").
   */
  output(text: string, title: string): void;
  /** Show an error and fail the command. */
  error(error: EditorError): void;
  /** Fail the command with no message (Vim's beep): a macro stops, `.` records nothing. */
  fail(): void;

  // ---- the buffer's language (`languageFeatures.ts`) ----
  readonly language: Language;
  /** What the buffer's language servers offer; none without a server. */
  readonly features: LanguageFeatures;
  readonly gitLines: GitLines;
  readonly floats: Floats;
  readonly pickers: PickerPort;
  readonly prompts: Prompts;
}

export interface MotionContext extends CommandContext {
  readonly operator: string | undefined;
  /** As `OperatorTarget.forced`. */
  readonly forced: Forced | undefined;
}

export interface TextObjectContext extends MotionContext {
  readonly objectKind: ObjectKind;
}

/**
 * Where a cursor goes after the change: a position, or a head and an anchor
 * (with a curswant, or measured from where it lands), in the coordinates
 * before the change; or a line and where on it (`LineX`), the column found
 * once the view has the text after. A function of the text after (`Placement`) answers in
 * the coordinates after.
 */
export type AfterChange =
  | Pos
  | (CursorPlace & Partial<Pick<Cursor, "wantX">>)
  | OnLine;
export interface OnLine {
  readonly lineNumber: number;
  readonly x: LineX;
}
/** Where on a line: at a curswant x of its first row, that row's end, or its first non-blank. */
export type LineX = WantX | "nonBlank";
/** How long an answer is waited for before the wait is said, and given up. */
export type Deadline =
  | { readonly kind: "after"; readonly ms: number }
  /** It is the person who answers: nothing is said, and nothing given up. */
  | { readonly kind: "person" }
  /** The wait is said, and never given up. */
  | { readonly kind: "none" };
export interface AwaitOptions {
  readonly deadline: Exclude<Deadline, { readonly kind: "none" }>;
  readonly ignoreChanges?: boolean;
}
export type Placement = AfterChange | ((after: AfterEdits) => AfterChange);

export interface AfterEdits {
  readonly buffer: TextLines;
  /** Where an edit's new text is now (end exclusive). */
  rangeOf(edit: EditRef): Range;
  /** The lines an edit's text is on now: those it put in, of an edit of whole lines, or the line now where those it took were. */
  linesOf(edit: EditRef): LineSpan;
  /** Where a position before the change is now. */
  map(p: Pos, gravity?: Gravity): Pos;
}

/** Lines before a change, and the line the first of them is on after it (`ChangeContext.carryMarks`). */
export type MovedLines = (
  after: AfterEdits,
) => readonly { readonly from: LineSpan; readonly to: number }[];

/**
 * What a command was about, whole (`ChangeContext.markChanged`): in the
 * coordinates before it, or asked for once its edits are applied.
 */
export type ChangedText =
  | readonly TypedRange[]
  | ((after: AfterEdits) => readonly TypedRange[]);

/**
 * The whole lines an edit puts in (`insertLines`, `replaceLines`), which its
 * range and text do not tell: how many, and whether they begin on the line
 * its range starts on or, put after the last line, on the next.
 */
export interface LinesPut {
  readonly first: 0 | 1;
  readonly count: number;
}

/** One edit of the change, to ask where its text went (`AfterEdits.rangeOf`). */
export interface EditRef {
  readonly index: number;
}

export interface InsertOptions {
  readonly replace?: boolean;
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

export interface JumpOptions {
  /** In a window of its own below, which it splits off. */
  readonly split?: boolean;
}

export interface ChangeContext extends MotionContext {
  readonly registers: Registers;
  /**
   * Replace `range` (in the coordinates before the command) with `text`. The
   * edits of one command are applied together when it returns, so they may not
   * overlap (touching is fine). `lines`: it is of whole lines.
   */
  edit(range: Range, text: string, lines?: LinesPut): EditRef;
  /**
   * `'[` and `']` are the ends of `what` (`docs/editor.md` "Marks, jumps,
   * macros"). So they are after `:sort`, `:ret`, `:left` and the like too,
   * which leave Neovim's where they were. (Of whole lines Neovim's column is
   * that of the cursor, 1 or the end, by the command, which `:help '[` does not
   * tell: only the lines are the same there.)
   */
  markChanged(what: ChangedText): void;
  /**
   * The lines `what` were put elsewhere whole (`:m`), or anew where they
   * were (`:sort`), by edits that take them away: the marks on them, and the
   * last selection (`gv`), are on the lines at the same distance from `to`.
   */
  carryMarks(what: MovedLines): void;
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
  ask(
    question: CommandQuestion,
    answer: (ctx: ExContext, key: Key) => void,
  ): boolean;
  /**
   * Wait for `pending` (`docs/language-servers.md` "Async results"): `then`
   * runs with its answer as a command of its own, on the text and cursors as
   * they are then (`ctx` is its context).
   *
   * `"person"`: the wait is for the person's choice (a quick pick, a name
   * typed): no deadline and no busy status. `ignoreChanges`: the answer does
   * not depend on the text (`workspace/executeCommand`'s, during which the
   * server's own edits arrive), so the buffer changing meanwhile does not fail
   * the command.
   *
   * False, with `CANNOT_WAIT` and `pending` cancelled, where it may not wait;
   * an ex command with more commands after it on its line has its wait taken
   * back with the same error.
   */
  awaitResult<T>(
    pending: PendingAnswer<T>,
    then: (ctx: ExContext, value: T) => void,
    options: AwaitOptions,
  ): boolean;
  /**
   * The page's edit applier: a language server's `WorkspaceEdit`
   * applied with this command's buffer as `here`
   * (`ctx.edits.apply(edit, ctx)`); default: refused.
   */
  readonly edits: WorkspaceEdits;
  /** The command is a jump: the jump hooks hear where the primary was (`''`, the jump list), unless it ends there; `"always"`: even then (`:g`, whose commands go on from the first line). */
  markJump(always?: "always"): void;
  /**
   * Jump to `to` as a deferred motion does (`MotionResult.defer`): one
   * cursor there, in this buffer or in the buffer of its file (opened when
   * the session has none), the jump list told. A container file opens as
   * one: its buffer is `on: "toolchain"`.
   */
  jumpTo(to: JumpLocation, options?: JumpOptions): void;
  /** False for a buffer the session has read-only. */
  readonly modifiable: boolean;
  readonly options: OptionsPort;
  /**
   * Run an ex command line (`:` itself, `@:`, `<D-s>`), as one more step of
   * this command: every command of it (`|`) in one undo step. False when
   * it failed (an error, a beep), where the line stopped; the command fails
   * with it. `keepJumps`: nothing it does is a jump (`:g`, which is one itself).
   */
  runEx(line: string, options?: { readonly keepJumps?: true }): boolean;
  /** Whether it, or a line it ran (`runEx`), failed with an error said, not with a beep alone. */
  readonly refused: boolean;
  enterMode(mode: "normal" | VisualMode): void;
  /** Enter insert (or replace) mode at the cursors after the change. */
  startInsert(options?: InsertOptions): void;
  /**
   * Undo `count` steps (`u`), or as many as there are; with none the command
   * fails. Not with edits of this command's own.
   */
  undo(count: number): void;
  /** Redo `count` steps (`CTRL-R`), as `undo`. */
  redo(count: number): void;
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
  feedKeys(keys: readonly Key[], options?: FeedOptions): boolean;
  oneUndoStep<T>(f: () => T): T;
  /** The register a macro is being recorded into (`q`), or `undefined`. */
  readonly recording: string | undefined;
  startRecording(register: string): void;
  /** The keys typed since `startRecording`, without this command's own. */
  stopRecording(): readonly Key[];
  readonly session: SessionPort;
}

export interface SessionPort {
  readonly state: Session;
  readonly windowId: PageId;
  /**
   * Carry out an operation's step (`docs/editor.md` "Buffers, windows, tab
   * pages"). False when it failed.
   */
  apply(step: SessionStep): boolean;
  /** The tree's tabs, as the page last heard them (`session/treeTabs.ts`). */
  tabs(): TreeTabs;
}

/** What ends an undo step in an insert: an edit of its own, or a cursor key. */
export type BreaksUndo = "edit" | "cursor";

export interface InsertContext
  extends CommandContext,
    Pick<
      ChangeContext,
      "registers" | "edit" | "placeCursor" | "placeCursors" | "undo" | "redo"
    > {
  readonly insert: InsertPrimitives;
  /** The undo step ends here and another starts, before an edit (`i_CTRL-W`, a paste) or a cursor key's move, where the engine's one rule says it does (`Engine.breakUndo`). */
  breakUndo(by: BreaksUndo): void;
  /**
   * `i_CTRL-O`: normal mode for one command, then back to this insert (or
   * replace) mode, the same insert going on; `<Esc>` before the command is
   * complete goes back too. The keys of that command are not in the insert
   * log. `then`: keys taken as typed in that normal mode at once, as if
   * after `CTRL-O` (the GUI keys of insert mode: `<D-s>` is `<C-o><D-s>`).
   */
  oneNormalCommand(then?: readonly Key[]): void;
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
   * A cursor key moved the cursors: the insert starts again after this command
   * (`docs/editor.md` "Insert mode's cursor keys"). The step undo has here is
   * `breakUndo`'s, which the command calls.
   */
  restartInsert(): void;
}

export interface CommandQuestion {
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

export interface ExCommand {
  /** The full name of the command's entry (`""` for a line that is only a range: `:5`). */
  readonly name: string;
  readonly bang: boolean;
  readonly machine?: boolean;
  /**
   * The argument as typed, after the name, `!`, the register and the count
   * and the blanks before it (to the `|` that ends the command, with `\|`
   * as `|`, for a command that `|` ends).
   */
  readonly args: string;
  /**
   * The line spans of the range typed, `start <= end`, sorted and none
   * overlapping (each line once), or `undefined` when no range was typed (each
   * command has its default: `exSpans` gives the two usual ones). How many
   * spans a range is with several cursors: `docs/editor.md` "Multiple cursors".
   * A count (`ExSpec.count`) is applied to them already. For an entry whose
   * range is a number (`ExSpec.range` `"number"`) they are the numbers typed,
   * as one span: `$` (and `%`'s end) is `Infinity`, `%` starts at 1, 0 stays.
   */
  readonly spans: readonly LineSpan[] | undefined;
  /** The range typed is from one address to another (`:3,3`, `'<,'>`), or a count follows the one address (`:3j 1`). */
  readonly fromTo?: boolean;
  readonly register?: string;
  readonly count?: number;
}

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
 * One server as it stands for a buffer (`LspInfoView`): every server a
 * host is given, of the buffer's language or not. What the page decides
 * itself (`HostDocuments`: a setting, a buffer no server can read) it says
 * in the host's words.
 */
export interface LspServerRow extends LspStanding, ServerDeclared {
  /** Which host runs it (`machine+toolchain`, `toolchain`, `ui`). */
  readonly host: string;
  /** It takes the buffer's language: the status item's servers are these. */
  readonly forLanguage: boolean;
}

/** `:lsp info`: the servers as they stand for one buffer, and what keeps others away. */
export interface LspInfoView {
  /** The buffer's name, as `:ls` says it. */
  readonly buffer: string;
  readonly language: string;
  readonly rows: readonly LspServerRow[];
  /**
   * What keeps servers away that would otherwise be rows, until somebody
   * does something: a host down or lost, the settings file refused, an
   * extension's server not run.
   */
  readonly problems: readonly string[];
  /** What more servers are to come from by itself: a host starting. */
  readonly waits: readonly string[];
}

/**
 * The Workspace's language servers as the editor's host gives them
 * (`CreateEngine.lsp`; the page's is its hosts', `page/hosts.ts`): `:lsp`.
 * Each rejects, in words, when it cannot.
 */
export interface LspHost {
  /** The current buffer's view: what the page holds now, never asked. */
  info(): LspInfoView;
  /** Open Settings at the server to add for `language`. */
  add(language: string): Promise<void>;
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
  /** The Workspace's language servers (`:lsp`); reading it throws when the engine has none. */
  readonly lsp: LspHost;
}

export interface HookContext
  extends Pick<
    CommandContext,
    | "buffer"
    | "mode"
    | "cursors"
    | "option"
    | "get"
    | "set"
    | "features"
    | "view"
  > {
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
      readonly changes: readonly TextEdit[];
    }
  /**
   * The mode changed. `operated` is what the visual operator that changed it
   * acted on (`vd` leaving visual mode, `vc` entering insert mode); none for
   * `<Esc>`, `v`, a click and every other cause (Vim keeps the amount of the
   * last *operated* selection for `{count}v` apart from `gv`'s).
   */
  | (ModeChange & {
      readonly type: "mode";
      readonly operated?: Amount;
    })
  /** An insert began, the line it opened (`o`: `opened`) there: typing goes at the cursors. */
  | { readonly type: "insertStart"; readonly opened: boolean }
  /**
   * The engine has handled one input (a key, an IME commit, a command
   * line, the cursors the view reported) without an error, a command or
   * none: a hook that draws from the state draws now (the search
   * highlights after `/foo<CR>`, `n`, an edit, `:set editor.highlight_search true`).
   */
  | {
      readonly type: "inputDone";
      /**
       * What the input typed in insert mode, where it still is, when it was a person's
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
