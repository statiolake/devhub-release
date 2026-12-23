/**
 * One command's context (`Run`: every context of `context.ts` at once), and
 * how what it collected is applied (`finish`): the edits as one `Change`,
 * the cursors, the mode, the insert it starts, the jump.
 */

import { noGitLines, type GitLines } from "./gitLines";
import { Change, positionAtWantX } from "./change";
import {
  MODIFIABLE_OFF,
  type ChangeContext,
  type EditRef,
  type ExCommand,
  type ExContext,
  type ExShell,
  type LspHost,
  type SessionPort,
  type InsertContext,
  type InsertOptions,
  type JumpOptions,
  type OptionRef,
  type OptionsPort,
  type OptionValue,
  type Placement,
  type CommandQuestion,
  type StateRef,
  type TextLines,
  type TextObjectContext,
} from "./context";
import { clampPos } from "./cursors";
import { CANNOT_WAIT, type EngineCore } from "./engineCore";
import type { JumpLocation, PendingAnswer } from "./pending";
import {
  readExLine,
  resolveCommand,
  type ActionLine,
  type ParsedCommand,
} from "./ex/dispatch";
import {
  noCompletionMenu,
  noSignaturePopup,
  type SignaturePopup,
  noInlineSuggestions,
  noFloats,
  noPickers,
  noPrompts,
  noLanguageFeatures,
  noWorkspaceEdits,
  type CompletionMenu,
  type Floats,
  type PickerPort,
  type Prompts,
  type InlineSuggestions,
  type Language,
  type LanguageFeatures,
  type WorkspaceEdits,
} from "./languageFeatures";
import { RegisterStore } from "./registers";
import type { InsertLogItem } from "./repeat";
import type { Command, Forced, ObjectKind } from "./parser";
import { entryName } from "./entryKeys";
import { typedLine, parseKeys } from "./keys";
import { keymapMode } from "./modes";
import { actionRefusal } from "./registry";
import {
  isTyping,
  isVisual,
  type CursorSet,
  type Key,
  type Mode,
  type Range,
  type VisualMode,
} from "./types";
import type { WindowView } from "./view";
import { addBuffer, jumpToBuffer } from "../session/buffers";
import { splitWindow } from "../session/windows";
import { currentWindowId, type Session } from "../session/model";
import type { ExecutorServices } from "./services";
import { noSuchCommand } from "../../model/noSuchCommand";

interface RunInit {
  readonly command: Command;
  readonly operator?: string;
  readonly forced?: Forced;
  readonly objectKind?: ObjectKind;
  readonly exCommand?: ExCommand;
  /** Its line as typed, from it on. */
  readonly exLine?: string;
}

/** How deep `runEx` is, per engine: a command that asks runs only from a typed line's own (1). */
const exDepth = new WeakMap<EngineCore, number>();

/** A pane command while another one's answer is awaited (`:g` splitting per line). */
export const PANE_WAITS =
  "E: ペーンのコマンドの応答を待っている間は、次のペーンのコマンドを実行できません";

/** One command's context: every context of `context.ts` at once. */
export class Run
  implements ChangeContext, InsertContext, ExContext, TextObjectContext
{
  readonly buffer: TextLines;
  readonly view: WindowView;
  readonly mode: Mode;
  readonly cursors: CursorSet;
  readonly count: number | undefined;
  readonly register: string | undefined;
  readonly chars: readonly string[];
  readonly line: string | undefined;
  readonly operator: string | undefined;
  readonly forced: Forced | undefined;
  readonly objectKind: ObjectKind;
  private readonly exCommand: ExCommand | undefined;
  private readonly exLine: string | undefined;
  change: Change;
  failed = false;
  jumped = false;
  modeAfter: "normal" | VisualMode | undefined;
  /** The operator this command runs, which the mode hook hears it changed the mode. */
  modeBy: string | undefined;
  insertAfter: InsertOptions | undefined;

  constructor(
    readonly core: EngineCore,
    readonly services: ExecutorServices,
    init: RunInit,
  ) {
    const command = init.command;
    this.buffer = core.buffer;
    this.view = core.view;
    this.mode = core.mode;
    this.cursors = core.cursors;
    this.count = command.count;
    this.register = command.register;
    // The motion of an operator's target (its run has `operator`) gets the
    // target's characters and line (`df,`, `d/x<CR>`); the operator gets
    // its own (`ysw)`, `ysf,)`).
    const ofTarget =
      init.operator !== undefined &&
      command.kind === "operator" &&
      command.target.kind === "motion";
    this.chars =
      command.kind === "textObject" || command.kind === "feed"
        ? []
        : ofTarget && command.target.kind === "motion"
          ? command.target.chars
          : command.chars;
    this.line =
      ofTarget &&
      command.kind === "operator" &&
      command.target.kind === "motion"
        ? command.target.line
        : command.kind === "motion" || command.kind === "action"
          ? command.line
          : undefined;
    this.operator = init.operator;
    this.forced = init.forced;
    this.objectKind = init.objectKind ?? "inner";
    this.exCommand = init.exCommand;
    this.exLine = init.exLine;
    this.change = new Change(core.buffer, core.cursors, core.mode);
    this.commandOf = command;
  }

  /** The command this context runs for. */
  readonly commandOf: Command;

  get command(): ExCommand {
    if (!this.exCommand)
      throw new Error("context: command is an ex command's alone");
    return this.exCommand;
  }

  get insert() {
    return this.core.insert;
  }

  option<T extends OptionValue>(ref: OptionRef<T>): T {
    return this.services.options.get(
      ref.key,
      this.core.buffer,
      this.services.window,
    ) as T;
  }
  get options(): OptionsPort {
    const { options, window } = this.services;
    const buffer = this.core.buffer;
    const known = (name: string) => {
      const entry = options.find(name);
      if (!entry)
        throw new Error(`options: no setting ${JSON.stringify(name)}`);
      return entry;
    };
    return {
      find: (name) => options.find(name),
      list: () => options.list(),
      resolve: (name) => options.resolve(known(name).key, buffer, window),
      set: (name, value, scope) =>
        options.set(known(name).key, value, scope, buffer, window),
      persist: (name, value, scope) =>
        options.persist(known(name).key, value, scope, buffer),
    };
  }
  get<T>(ref: StateRef<T>): T {
    return this.services.state.get(ref, this.core.buffer.id);
  }
  set<T>(ref: StateRef<T>, value: T): void {
    this.services.state.set(ref, this.core.buffer.id, value);
  }
  message(text: string): void {
    this.core.setMessage({ text, error: false });
  }
  output(text: string, title: string): void {
    this.core.setMessage({ text, error: false, output: title });
  }
  error(text: string): void {
    this.core.setMessage({ text, error: true });
    this.failed = true;
  }
  fail(): void {
    this.failed = true;
  }
  // ---- the buffer's language ----
  get language(): Language {
    const { options, language } = this.services;
    const id = options.has("editor.language")
      ? String(
          options.get(
            "editor.language",
            this.core.buffer,
            this.services.window,
          ),
        )
      : "plaintext";
    return language?.languages?.facts(id) ?? { id };
  }
  get features(): LanguageFeatures {
    return this.services.language?.features ?? noLanguageFeatures;
  }
  get gitLines(): GitLines {
    return this.services.gitLines ?? noGitLines;
  }
  get floats(): Floats {
    return this.services.language?.floats ?? noFloats;
  }
  get prompts(): Prompts {
    return this.services.language?.prompts ?? noPrompts;
  }
  get pickers(): PickerPort {
    return this.services.language?.pickers ?? noPickers;
  }
  get edits(): WorkspaceEdits {
    return this.services.language?.edits ?? noWorkspaceEdits;
  }
  get inline(): InlineSuggestions {
    const inline = this.services.language?.inline;
    return inline && !this.core.fed ? inline : noInlineSuggestions;
  }
  get menu(): CompletionMenu {
    const menu = this.services.language?.menu;
    return menu && !this.core.fed ? menu : noCompletionMenu;
  }

  get signature(): SignaturePopup {
    const signature = this.services.language?.signature;
    return signature && !this.core.fed ? signature : noSignaturePopup;
  }

  get shell(): ExShell {
    const host = this.services.shell;
    if (!host)
      throw new Error("context: no shell was given (createEngine's shell)");
    const buffer = this.core.buffer.id;
    return {
      cwd: host.cwd,
      file: host.fileOf(buffer),
      run: (requests, then) => {
        // Not `this`: the answer comes as a command of its own, on the text as it is then.
        const init: RunInit = {
          command: this.commandOf,
          exCommand: this.exCommand,
        };
        const waits = this.core.suspendForShell(
          (done) => host.start(requests, done),
          (outcome) => {
            const run = new Run(this.core, this.services, init);
            if ("error" in outcome) run.error(outcome.error);
            else then(run, outcome.results);
            finish(run, this.core);
            return !run.failed;
          },
        );
        if (!waits) {
          this.error(
            "E: シェルコマンドは送り込まれたキーや `.` からは実行できません",
          );
        }
      },
    };
  }
  get lsp(): LspHost {
    const host = this.services.lsp;
    if (!host)
      throw new Error(
        "context: no language servers were given (createEngine's lsp)",
      );
    return host;
  }
  get session(): SessionPort {
    const host = this.services.session;
    if (!host)
      throw new Error("context: no session was given (createEngine's session)");
    return {
      get state() {
        return host.state;
      },
      get window() {
        return currentWindowId(host.state);
      },
      apply: (step) => {
        // One wait at a time: a second pane command (`:g` making one per
        // line) is refused before it is sent.
        if (
          this.core.suspended &&
          step.effects.some((effect) => effect.type === "pane")
        ) {
          this.error(PANE_WAITS);
          return false;
        }
        const answer = host.apply(step);
        if (step.error !== undefined) {
          this.error(step.error);
          if (step.unsaved !== undefined)
            this.core.setMessage({
              text: step.error,
              error: true,
              unsaved: step.unsaved,
              line: this.exLine,
            });
        } else if (step.beep === true) this.fail();
        // The tree's answer: what follows (typed, fed, the rest of the
        // line) waits for it, at any depth, and goes on in the window that
        // results; a refusal fails the command, with the tree's words.
        if (answer !== undefined)
          this.core.suspendForResult(answer, "none", () => true, true);
        return step.error === undefined && step.beep !== true;
      },
      tabs: () => host.tabs(),
    };
  }
  get modifiable(): boolean {
    return modifiable(this.core, this.services);
  }
  get cursorsNow(): CursorSet {
    return this.core.cursors;
  }
  edit(range: Range, text: string): EditRef {
    return this.change.edit(range, text);
  }
  placeCursor(index: number, at: Placement): void {
    this.change.placeCursor(index, at);
  }
  placeCursors(places: readonly Placement[], primary: number): void {
    this.change.placeCursors(places, primary);
  }
  markJump(): void {
    this.jumped = true;
  }
  jumpTo(to: JumpLocation, options?: JumpOptions): void {
    jumpTo(this, to, options);
  }
  runEx(line: string): boolean {
    // A command waits (`2@:` after the first waited): the line goes on after
    // it, typed, as the rest of a macro does.
    if (this.core.suspended) {
      return this.feedKeys(typedLine(line), { noremap: true });
    }
    const { devhub, registry } = this.services;
    const read = readExLine(
      line,
      registry,
      (one) => devhub?.owns(one) === true,
    );
    if (read.kind === "devhub") {
      devhub?.run(line);
      return true;
    }
    // What this command did so far goes first, so the ex command sees it.
    finish(this, this.core);
    if (read.kind === "action") return this.pressAction(read.action);
    const depth = (exDepth.get(this.core) ?? 0) + 1;
    exDepth.set(this.core, depth);
    let ok: boolean;
    try {
      ok = this.runCommands(
        this.core,
        this.services,
        line,
        read.commands,
        0,
        depth,
      );
    } finally {
      exDepth.set(this.core, depth - 1);
    }
    if (!ok) this.failed = true;
    return ok;
  }
  /**
   * A line naming an action (`action:<id>`): the action, as its key would
   * run in this mode (`docs/editor.md` "Actions on the command line"); one
   * that is not, or not of this mode, fails saying why.
   */
  private pressAction(action: ActionLine): boolean {
    const fail = (why: string) => {
      this.error(why);
      return false;
    };
    if ("error" in action) return fail(action.error);
    const name = entryName(action);
    const { registry } = this.services;
    const entry =
      action.kind === "action"
        ? registry.findAction(action.id)
        : registry.findAlias(action.id);
    if (entry === undefined) return fail(`E492: ${noSuchCommand(name)}`);
    const mode = keymapMode(this.core.mode);
    const refused =
      mode === "normal" || mode === "visual"
        ? actionRefusal(entry, mode)
        : "ノーマルモードで使う操作です";
    if (refused !== undefined) return fail(`${name}: ${refused}`);
    if (entry.kind === "alias") {
      // Its keys, typed as DevHub's own after the count, as its key's are.
      const typed = this.feedKeys(
        [
          ...(action.count === undefined ? [] : [...String(action.count)]),
          ...parseKeys(entry.to),
        ],
        { noremap: true },
      );
      if (!typed) this.failed = true;
      return typed;
    }
    const chars = entry.chars;
    const recording = this.core.recording !== undefined;
    const outcome = this.core.pressAction(
      {
        kind: "action",
        id: entry.id,
        chars:
          typeof chars === "function"
            ? (got) => chars({ recording, chars: got })
            : (chars ?? 0),
        ...(entry.line === undefined ? {} : { line: entry.line }),
      },
      action.count,
    );
    if (outcome.failed) this.failed = true;
    return !outcome.failed;
  }
  /**
   * The commands of a line from `from` on, in `core` (one undo step there).
   * After one that changed the current window (`:sp | s/a/b/`, `:e other |
   * normal dd`) the rest runs in the new window's engine (`elsewhere`).
   */
  private runCommands(
    core: EngineCore,
    services: ExecutorServices,
    line: string,
    commands: readonly ParsedCommand[],
    from: number,
    depth: number,
  ): boolean {
    return core.oneUndoStep(() => {
      for (let index = from; index < commands.length; index++) {
        const parsed = commands[index];
        if (index > from) {
          const there = services.elsewhere?.();
          if (there !== undefined && "error" in there) {
            this.error(there.error);
            return false;
          }
          if (there !== undefined && there.core !== core) {
            const next = there;
            return next.core.continueFrom(core, () => {
              const outer = exDepth.get(next.core);
              exDepth.set(next.core, depth);
              try {
                return this.runCommands(
                  next.core,
                  next.services,
                  line,
                  commands,
                  index,
                  depth,
                );
              } finally {
                if (outer === undefined) exDepth.delete(next.core);
                else exDepth.set(next.core, outer);
              }
            });
          }
        }
        if (parsed.error !== undefined) {
          this.error(parsed.error);
          return false;
        }
        // An empty line, or nothing between two `|`.
        const entry = parsed.entry;
        if (!entry) continue;
        // An ex command's count and register are only what follows its name.
        const command = {
          kind: "action" as const,
          id: `:${entry.name}`,
          chars: [],
          keys: [],
          count: undefined,
          register: undefined,
        };
        const resolved = resolveCommand(
          new Run(core, services, { command }),
          parsed,
        );
        if ("error" in resolved) {
          this.error(resolved.error);
          return false;
        }
        const run = new Run(core, services, {
          command,
          exCommand: resolved,
          exLine: line.slice(parsed.start),
        });
        entry.run(run, resolved);
        finish(run, core);
        if (run.failed) return false;
        // A command that asks (`ask`) ends its line: what follows would run
        // before the answers.
        const more = commands
          .slice(index + 1)
          .some((c) => c.entry !== undefined || c.error !== undefined);
        if (core.question !== undefined && (more || depth > 1)) {
          core.withdrawQuestion();
          this.error(
            "E: 確認するコマンド (:s///c) はコマンド行の最後に置き、ほかから実行することはできません",
          );
          return false;
        }
        // A command that waits (`:vs`, `:lsp format`): what follows runs
        // after the answer, as typed, in the window current then
        // (`:vs | e a`), and not if the answer failed.
        if (core.suspended && more) {
          const rest = line.slice(commands[index + 1]!.start);
          core.feedKeys(typedLine(rest), { noremap: true });
          return true;
        }
      }
      return true;
    });
  }
  ask(
    question: CommandQuestion,
    answer: (ctx: ExContext, key: Key) => void,
  ): boolean {
    if (this.core.question !== undefined) return false;
    // Not `this`: each answer is a command of its own, on the text as it is then.
    const init: RunInit = {
      command: this.commandOf,
      exCommand: this.exCommand,
    };
    return this.core.suspendForKey(question, (key) => {
      const run = new Run(this.core, this.services, init);
      answer(run, key);
      finish(run, this.core);
      return !run.failed;
    });
  }
  awaitResult<T>(
    pending: PendingAnswer<T>,
    then: (ctx: ExContext, value: T) => void,
    options: {
      readonly deadlineMs: number | "person";
      readonly ignoreChanges?: boolean;
    },
  ): boolean {
    // An ex command may wait as its typed line's own (depth 1); any other
    // command only when no ex line runs it (`:normal`, `:g`).
    const depth = exDepth.get(this.core) ?? 0;
    if (depth > (this.exCommand ? 1 : 0) || this.core.suspended) {
      pending.cancel();
      this.error(CANNOT_WAIT);
      return false;
    }
    // Not `this`: the answer comes as a command of its own, on the text as it is then.
    const init: RunInit = {
      command: this.commandOf,
      exCommand: this.exCommand,
    };
    this.core.suspendForResult(
      pending,
      options.deadlineMs,
      (value) => {
        const run = new Run(this.core, this.services, init);
        then(run, value);
        finish(run, this.core);
        return !run.failed;
      },
      options.ignoreChanges === true,
    );
    return true;
  }
  enterMode(mode: "normal" | VisualMode): void {
    this.modeAfter = mode;
  }
  startInsert(options: InsertOptions = {}): void {
    this.insertAfter = options;
  }
  breakUndo(by: "edit" | "cursor"): void {
    this.core.breakUndo(by);
  }
  oneNormalCommand(then?: readonly Key[]): void {
    this.core.oneNormalCommand(then);
  }
  logAs(items: readonly InsertLogItem[]): void {
    this.core.logAs(items);
  }
  restartInsert(): void {
    this.core.restartInsert();
  }
  private settled(what: string): void {
    if (this.change.touched) {
      throw new Error(
        `context: ${what} after edits or placements of the command's own`,
      );
    }
  }
  undo(count: number): number {
    this.settled("undo");
    return this.core.undo(count);
  }
  redo(count: number): number {
    this.settled("redo");
    return this.core.redo(count);
  }
  repeatLast(count: number | undefined): boolean {
    this.settled("repeatLast");
    if (this.core.suspended) {
      this.error(CANNOT_WAIT);
      return false;
    }
    return !this.core.repeatLast(count).failed;
  }
  feedKeys(
    keys: readonly Key[],
    options?: { readonly oneUndoStep?: boolean; readonly noremap?: boolean },
  ): boolean {
    finish(this, this.core);
    return !this.core.feedKeys(keys, options).failed;
  }
  oneUndoStep<T>(f: () => T): T {
    finish(this, this.core);
    return this.core.oneUndoStep(f);
  }
  get recording(): string | undefined {
    return this.core.recording;
  }
  startRecording(register: string): void {
    this.core.startRecording(register);
  }
  stopRecording(): readonly Key[] {
    return this.core.stopRecording();
  }
  get lastInserted(): string | undefined {
    return this.core.lastInserted;
  }
  get registers(): RegisterStore {
    return this.services.registers;
  }
}

/** Whether `core`'s buffer may be changed: not when the session has it read-only. */
function modifiable(core: EngineCore, services: ExecutorServices): boolean {
  if (services.readOnly === true) return false;
  const entry = services.session?.state.buffers.get(core.buffer.id);
  return entry?.readOnly !== true && entry?.kind !== "list";
}

/**
 * A read-only buffer (`ChangeContext.modifiable`): the run's edits and the
 * insert mode it starts are dropped, with E21; its other placements go with
 * them (they are of the text after the edits). A visual mode it was in ends.
 */
function refuseChanges(run: Run, core: EngineCore): void {
  const inInsert = isTyping(core.mode);
  const starts = run.insertAfter !== undefined && !inInsert;
  if (run.change.edits.length === 0 && !starts) return;
  if (modifiable(core, run.services)) return;
  run.error(MODIFIABLE_OFF);
  run.change = new Change(core.buffer, core.cursors, core.mode);
  if (starts) {
    run.insertAfter = undefined;
    if (isVisual(core.mode)) run.modeAfter ??= "normal";
  }
}

/** Apply what a run collected: the edits, the cursors, the mode; then the jump. */
export function finish(run: Run, core: EngineCore): void {
  refuseChanges(run, core);
  const target: Mode = run.insertAfter
    ? run.insertAfter.replace
      ? "replace"
      : "insert"
    : (run.modeAfter ?? core.mode);
  // A command of `i_CTRL-O` leaves the caret where the insert goes on: past
  // the line's last character too (`<C-o>D`).
  const caret = target === "normal" ? (core.returnsTo ?? target) : target;
  if (run.jumped) emitJump(core, run.cursors);
  const startsInsert = run.insertAfter !== undefined && !isTyping(core.mode);
  if (run.change.touched) {
    const edits = run.change.edits.length > 0;
    // One command, one undo step: closed before it, and after it unless an
    // insert goes on with it (the insert's <Esc> closes it).
    if (edits && !isTyping(core.mode)) core.undoStop();
    const applied = run.change.apply(caret);
    if (edits && !isTyping(target)) core.undoStop();
    switchMode(core, target, run.modeBy);
    let set = applied.set;
    if (applied.atX.length > 0) {
      const cursors = [...set.cursors];
      for (const { index, x } of applied.atX) {
        const c = cursors[index];
        const head = clampPos(
          core.buffer,
          positionAtWantX(core.view, c.head.lineNumber, x),
          caret,
        );
        cursors[index] = { head, anchor: head, wantX: x };
      }
      set = { ...set, cursors };
    }
    core.setCursors(resolveWantX(core, set));
  } else {
    switchMode(core, target, run.modeBy);
  }
  if (startsInsert && run.insertAfter) {
    const options = run.insertAfter;
    const before = options.beforeEach;
    // What it does before typing is undone to where the command started.
    core.stepFrom(run.cursors, () =>
      core.beginInsert(
        options,
        before &&
          ((repetition) => {
            const again = new Run(core, run.services, {
              command: run.commandOf,
            });
            before(again, repetition);
            if (!again.change.touched) {
              core.setCursors(core.placesToSet(core.insert.cursors()));
            }
            finish(again, core);
          }),
      ),
    );
  }
  run.insertAfter = undefined;
  // A second finish (after runEx) has nothing left to do.
  run.change = new Change(core.buffer, core.cursors, core.mode);
  run.jumped = false;
}

function switchMode(
  core: EngineCore,
  target: Mode,
  operator: string | undefined,
): void {
  if (core.mode === target) return;
  if (target === "normal") core.setMode("done", operator);
  else core.setMode(target, operator);
}

export function emitJump(core: EngineCore, before: CursorSet): void {
  core.emit({ type: "jump", from: before.cursors[before.primary].head });
}

/** Curswant measured where it was left to be. */
export function resolveWantX(core: EngineCore, set: CursorSet): CursorSet {
  return {
    ...set,
    cursors: set.cursors.map((c) =>
      typeof c.wantX === "number" && Number.isNaN(c.wantX)
        ? { ...c, wantX: core.view.xOf(c.head) }
        : c,
    ),
  };
}

/**
 * A place a language server named, opened: one cursor at `to`, in this
 * buffer or the one it names, in this window or one split off it.
 */
export function jumpTo(
  ctx: Run,
  to: JumpLocation,
  { split = false }: JumpOptions = {},
): void {
  let buffer = to.buffer;
  let session: Session | undefined;
  if (to.file !== undefined) {
    // A container file opens as one: its own buffer, marked.
    const added = addBuffer(ctx.session.state, to.file);
    buffer = added.buffer;
    session = added.session;
  }
  if (split) {
    buffer ??= ctx.buffer.id;
    const port = ctx.session;
    if (
      !port.apply(splitWindow(session ?? port.state, { side: "below", buffer }))
    )
      return;
    // The window split off is the current one now.
    session = port.state;
  } else if (buffer === undefined || buffer === ctx.buffer.id) {
    ctx.markJump();
    ctx.core.arrive();
    ctx.placeCursors([to.pos], 0);
    return;
  }
  // As `MotionResult.buffer`: the jump is heard here, then the window shows it.
  if (!split) emitJump(ctx.core, ctx.cursors);
  const port = ctx.session;
  port.apply(
    jumpToBuffer(session ?? port.state, {
      window: port.window,
      cursors: ctx.cursors,
      buffer,
      pos: to.pos,
      opened: true,
    }),
  );
}
