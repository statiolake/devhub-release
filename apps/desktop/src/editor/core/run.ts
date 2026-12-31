/**
 * One command run: its context (`Run`), and how what it collected is applied
 * (`finish`).
 */

import type { HistoryWay } from "./buffer";
import type { SettingValue } from "../../model/settingLayers";
import { noSetting } from "./optionStore";
import {
  vimError,
  uncoded,
  type EditorError,
  type ErrorCode,
} from "../../model/vimErrors";
import { bindingOf } from "./keymapTables";
import { noGitLines, type GitLines } from "./gitLines";
import { Change, positionAtWantX } from "./change";
import type {
  AwaitOptions,
  ChangeContext,
  ChangedText,
  MovedLines,
  EditRef,
  ExCommand,
  ExContext,
  ExShell,
  LspHost,
  SessionPort,
  InsertContext,
  InsertOptions,
  JumpOptions,
  OptionRef,
  OptionsPort,
  Placement,
  CommandQuestion,
  StateRef,
  TextLines,
  TextObjectContext,
  BreaksUndo,
  LinesPut,
} from "./context";
import { carryMarks, marksOf, setChangeMarks } from "./actions/marks";
import { clampPos, mapPos } from "./cursors";
import {
  type CommandAgain,
  errorMessage,
  CANNOT_WAIT,
  type EngineCore,
  type FeedOptions,
} from "./engineCore";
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
import { actionRefusal, NORMAL_ONLY, takesActions } from "./registry";
import {
  primaryOf,
  isTyping,
  isVisual,
  posEquals,
  type CursorSet,
  type Key,
  type Mode,
  type Pos,
  type Range,
  type VisualMode,
  type Amount,
} from "./types";
import type { WindowView } from "./view";
import { addBuffer, jumpToBuffer } from "../session/buffers";
import { splitWindow } from "../session/windows";
import {
  isChangeable,
  isFailed,
  currentWindowId,
  type Session,
} from "../session/model";
import type { ExecutorServices } from "./services";
import { noSuchCommand } from "../../model/noSuchCommand";

interface RunInit {
  readonly command: Command;
  readonly operator?: string;
  readonly forced?: Forced;
  readonly objectKind?: ObjectKind;
  readonly exCommand?: ExCommand;
  readonly again?: CommandAgain;
}

/** How deep `runEx` is, per engine: a command that asks runs only from a typed line's own (1). */
const exDepth = new WeakMap<EngineCore, number>();

/** The engines running a command whose jumps are none (`runEx`'s `keepJumps`). */
const keepingJumps = new WeakSet<EngineCore>();

export const PANE_WAITS = uncoded(
  "ペーンのコマンドの応答を待っている間は、次のペーンのコマンドを実行できません",
);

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
  private readonly again: CommandAgain | undefined;
  change: Change;
  failed = false;
  refused = false;
  jumped: boolean | "always" = false;
  modeAfter: "normal" | VisualMode | undefined;
  /** What the visual operator this command runs acts on, which the mode hook hears of. */
  operated: Amount | undefined;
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
    const typed =
      init.operator !== undefined &&
      command.kind === "operator" &&
      command.target.kind === "motion"
        ? command.target
        : command;
    this.chars = "chars" in typed ? typed.chars : [];
    this.line = "line" in typed ? typed.line : undefined;
    this.operator = init.operator;
    this.forced = init.forced;
    this.objectKind = init.objectKind ?? "inner";
    this.exCommand = init.exCommand;
    this.again = init.again;
    this.change = new Change(core.buffer, core.cursors, core.mode);
    this.commandOf = command;
  }

  readonly commandOf: Command;

  get command(): ExCommand {
    if (!this.exCommand)
      throw new Error("context: command is an ex command's alone");
    return this.exCommand;
  }

  get insert() {
    return this.core.insert;
  }

  option<T extends SettingValue>(ref: OptionRef<T>): T {
    return this.services.options.get(
      ref.key,
      this.core.buffer,
      this.services.windowId,
    ) as T;
  }
  get options(): OptionsPort {
    const { options, windowId: window } = this.services;
    const buffer = this.core.buffer;
    const known = (name: string) => {
      const entry = options.find(name);
      if (!entry) throw noSetting(name);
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
  message(text: string, code?: ErrorCode): void {
    this.core.setMessage({
      text,
      ...(code === undefined ? {} : { code }),
      error: false,
    });
  }
  output(text: string, title: string): void {
    this.core.setMessage({ text, error: false, output: title });
  }
  error(error: EditorError): void {
    this.core.setMessage(errorMessage(error));
    this.failed = true;
    this.refused = true;
  }
  fail(): void {
    this.failed = true;
  }
  get language(): Language {
    const { options, language } = this.services;
    const id = options.languageOf(this.core.buffer);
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
        const waits = this.core.suspendForShell(
          (done) => host.start(requests, done),
          (outcome) =>
            this.answered((run) => {
              if (outcome.kind === "refused")
                run.error(uncoded(outcome.refusal));
              else then(run, outcome.value);
            }),
        );
        if (!waits) {
          this.error(
            uncoded(
              "シェルコマンドは送り込まれたキーや `.` からは実行できません",
            ),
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
      get windowId() {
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
              ...errorMessage(step.error),
              unsaved: step.unsaved,
              again: this.again,
            });
        } else if (step.beep === true) this.fail();
        // The tree's answer: what follows (typed, fed, the rest of the
        // line) waits for it, at any depth, and goes on in the window that
        // results; a refusal fails the command, with the tree's words.
        if (answer !== undefined)
          this.core.suspendForResult(
            answer,
            { kind: "none" },
            () => true,
            true,
          );
        return !isFailed(step);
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
  edit(range: Range, text: string, lines?: LinesPut): EditRef {
    return this.change.edit(range, text, lines);
  }
  carryMarks(what: MovedLines): void {
    this.change.carryMarks(what);
  }
  markChanged(what: ChangedText): void {
    this.change.markChanged(what);
  }
  placeCursor(index: number, at: Placement): void {
    this.change.placeCursor(index, at);
  }
  placeCursors(places: readonly Placement[], primary: number): void {
    this.change.placeCursors(places, primary);
  }
  markJump(always?: "always"): void {
    this.jumped = always ?? true;
  }
  jumpTo(to: JumpLocation, options?: JumpOptions): void {
    jumpTo(this, to, options);
  }
  runEx(line: string, options?: { readonly keepJumps?: true }): boolean {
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
    finish(this);
    const keep = options?.keepJumps === true && !keepingJumps.has(this.core);
    if (keep) keepingJumps.add(this.core);
    try {
      return this.runRead(line, read);
    } finally {
      if (keep) keepingJumps.delete(this.core);
    }
  }
  private runRead(
    line: string,
    read: Exclude<ReturnType<typeof readExLine>, { kind: "devhub" }>,
  ): boolean {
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
  /** A line naming an action (`docs/editor.md` "Actions on the command line"). */
  private pressAction(line: ActionLine): boolean {
    const fail = (why: EditorError) => {
      this.error(why);
      return false;
    };
    if (line.kind === "refused") return fail(line.refusal);
    const action = line.value;
    const name = entryName(action);
    const { registry } = this.services;
    const entry = registry.findNamed(action);
    if (entry === undefined)
      return fail(vimError.notACommand(noSuchCommand(name)));
    const mode = keymapMode(this.core.mode);
    const refused = takesActions(mode)
      ? actionRefusal(entry, mode)
      : NORMAL_ONLY;
    if (refused !== undefined) return fail(uncoded(`${name}: ${refused}`));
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
    const outcome = this.core.pressAction(bindingOf(entry), action.count);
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
      let beeped = false;
      for (let index = from; index < commands.length; index++) {
        const parsed = commands[index];
        if (index > from) {
          const there = services.elsewhere?.();
          if (there?.kind === "refused") {
            this.error(there.refusal);
            return false;
          }
          if (there !== undefined && there.value.core !== core) {
            const next = there.value;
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
        if (resolved.kind === "refused") {
          this.error(resolved.refusal);
          return false;
        }
        const run = new Run(core, services, {
          command,
          exCommand: resolved.value,
          again: againOf(line, parsed),
        });
        entry.run(run, resolved.value);
        finish(run);
        // What only beeped (`:j` on the last line, `:u` with nothing to undo)
        // does not keep the rest of the line from running, as in Neovim; what
        // was refused in words does.
        if (run.refused) {
          this.refused = true;
          return false;
        }
        if (run.failed) beeped = true;
        // A command that asks (`ask`) ends its line: what follows would run
        // before the answers.
        const more = commands
          .slice(index + 1)
          .some((c) => c.entry !== undefined || c.error !== undefined);
        if (core.question !== undefined && (more || depth > 1)) {
          core.withdrawQuestion();
          this.error(
            uncoded(
              "確認するコマンド (:s///c) はコマンド行の最後に置き、ほかから実行することはできません",
            ),
          );
          return false;
        }
        // A command that waits (`:vs`, `:lsp format`): what follows runs
        // after the answer, as typed, in the window current then
        // (`:vs | e a`), and not if the answer failed.
        if (core.suspended && more) {
          const rest = line.slice(commands[index + 1]!.start);
          core.feedKeys(typedLine(rest), { noremap: true });
          return !beeped;
        }
      }
      return !beeped;
    });
  }
  /**
   * What an answer to this command does (`shell`, `ask`, `awaitResult`): a
   * command of its own, not `this`, on the text as it is then. Whether it went well.
   */
  private answered(go: (run: Run) => void): boolean {
    const run = new Run(this.core, this.services, {
      command: this.commandOf,
      exCommand: this.exCommand,
    });
    go(run);
    finish(run);
    return !run.failed;
  }
  ask(
    question: CommandQuestion,
    answer: (ctx: ExContext, key: Key) => void,
  ): boolean {
    if (this.core.question !== undefined) return false;
    return this.core.suspendForKey(question, (key) =>
      this.answered((run) => {
        answer(run, key);
      }),
    );
  }
  awaitResult<T>(
    pending: PendingAnswer<T>,
    then: (ctx: ExContext, value: T) => void,
    options: AwaitOptions,
  ): boolean {
    // An ex command may wait as its typed line's own (depth 1); any other
    // command only when no ex line runs it (`:normal`, `:g`).
    const depth = exDepth.get(this.core) ?? 0;
    if (depth > (this.exCommand ? 1 : 0) || this.core.suspended) {
      pending.cancel();
      this.error(CANNOT_WAIT);
      return false;
    }
    this.core.suspendForResult(
      pending,
      options.deadline,
      (value) =>
        this.answered((run) => {
          then(run, value);
        }),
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
  breakUndo(by: BreaksUndo): void {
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
  undo(count: number): void {
    this.restore("undo", count);
  }
  redo(count: number): void {
    this.restore("redo", count);
  }
  private restore(way: HistoryWay, count: number): void {
    this.settled(way);
    if (!this.modifiable) this.error(vimError.notModifiable());
    else if (this.core[way](count) === 0) this.fail();
  }
  repeatLast(count: number | undefined): boolean {
    this.settled("repeatLast");
    if (this.core.suspended) {
      this.error(CANNOT_WAIT);
      return false;
    }
    return !this.core.repeatLast(count).failed;
  }
  feedKeys(keys: readonly Key[], options?: FeedOptions): boolean {
    finish(this);
    return !this.core.feedKeys(keys, options).failed;
  }
  oneUndoStep<T>(f: () => T): T {
    finish(this);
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

function againOf(line: string, parsed: ParsedCommand): CommandAgain {
  const named = parsed.nameEnd;
  return {
    line: line.slice(parsed.start),
    forced: `${line.slice(parsed.start, named)}!${line.slice(named)}`,
  };
}

function modifiable(core: EngineCore, services: ExecutorServices): boolean {
  if (services.readOnly === true) return false;
  const { session } = services;
  return session === undefined || isChangeable(session.state, core.buffer.id);
}

/** Whether the run goes into insert or replace mode from another: an insert of its own, not one that goes on. */
const startsInsert = (run: Run): boolean =>
  run.insertAfter !== undefined && !isTyping(run.core.mode);

/**
 * A read-only buffer (`ChangeContext.modifiable`): the run's edits and the
 * insert mode it starts are dropped, with E21; its other placements go with
 * them (they are of the text after the edits). A visual mode it was in ends.
 */
function refuseChanges(run: Run): void {
  const { core } = run;
  const starts = startsInsert(run);
  if (run.change.edits.length === 0 && !starts) return;
  if (modifiable(core, run.services)) return;
  run.error(vimError.notModifiable());
  run.change = new Change(core.buffer, core.cursors, core.mode);
  if (starts) {
    run.insertAfter = undefined;
    if (isVisual(core.mode)) run.modeAfter ??= "normal";
  }
}

/** Apply what a run collected: the edits, the cursors, the mode; then the jump. */
export function finish(run: Run): void {
  const { core } = run;
  refuseChanges(run);
  const target: Mode = run.insertAfter
    ? run.insertAfter.replace
      ? "replace"
      : "insert"
    : (run.modeAfter ?? core.mode);
  // A command of `i_CTRL-O` leaves the caret where the insert goes on: past
  // the line's last character too (`<C-o>D`).
  const caret = target === "normal" ? (core.returnsTo ?? target) : target;
  // A jump that ends where it began is none (`G` on the last line, `:s` that
  // leaves the cursor in its place): `''` still leads where it did. Whether it
  // does is known only after the change; one with none went to another buffer.
  const { jumped } = run;
  const settled = jumped === true && run.change.touched;
  if (jumped && !settled) emitJump(core, primaryOf(run.cursors).head);
  const starts = startsInsert(run);
  const opens = starts && run.change.edits.length > 0;
  if (run.change.touched) {
    const { edits: changes } = run.change;
    const edits = changes.length > 0;
    const from = settled
      ? mapPos(primaryOf(run.cursors).head, changes).pos
      : undefined;
    // One command, one undo step: closed before it, and after it unless an
    // insert goes on with it (the insert's <Esc> closes it).
    if (edits && !isTyping(core.mode)) core.undoStop();
    const marked = marksOf(run);
    const applied = run.change.apply(caret);
    carryMarks(run, marked, run.change.movedLines());
    if (edits && !isTyping(target)) core.undoStop();
    switchMode(core, target, run.operated);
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
    if (from && !posEquals(from, primaryOf(set).head)) emitJump(core, from);
    core.setCursors(resolveWantX(core, set));
  } else {
    switchMode(core, target, run.operated);
  }
  setChangeMarks(run, run.change.changedText());
  if (starts && run.insertAfter) {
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
              core.takeInsertCursors();
            }
            finish(again);
          }),
      ),
    );
    // The step the command opened (`cw`, `o`) goes on with what is typed.
    if (opens) core.buffer.joinTyping();
  }
  run.insertAfter = undefined;
  // A second finish (after runEx) has nothing left to do.
  run.change = new Change(core.buffer, core.cursors, core.mode);
  run.jumped = false;
}

function switchMode(
  core: EngineCore,
  target: Mode,
  operated: Amount | undefined,
): void {
  if (core.mode === target) return;
  if (target === "normal") core.setMode("done", operated);
  else core.setMode(target, operated);
}

export function emitJump(core: EngineCore, from: Pos): void {
  if (keepingJumps.has(core)) return;
  core.emit({ type: "jump", from });
}

/** Curswant measured where it was left to be. */
export function resolveWantX(
  core: Pick<EngineCore, "view">,
  set: CursorSet,
): CursorSet {
  if (!set.cursors.some((c) => Number.isNaN(c.wantX))) return set;
  return {
    ...set,
    cursors: set.cursors.map((c) =>
      Number.isNaN(c.wantX) ? { ...c, wantX: core.view.xOf(c.head) } : c,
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
  let buffer = to.bufferId;
  let session: Session | undefined;
  if (to.file !== undefined) {
    const added = addBuffer(ctx.session.state, to.file);
    buffer = added.bufferId;
    session = added.session;
  }
  if (split) {
    buffer ??= ctx.buffer.id;
    const port = ctx.session;
    if (
      !port.apply(
        splitWindow(session ?? port.state, {
          side: "down",
          on: { kind: "buffer", bufferId: buffer },
        }),
      )
    )
      return;
    session = port.state;
  } else if (buffer === undefined || buffer === ctx.buffer.id) {
    ctx.markJump();
    ctx.core.arrive();
    ctx.placeCursors([to.pos], 0);
    return;
  }
  // As `MotionResult.buffer`: the jump is heard here, then the window shows it.
  if (!split) emitJump(ctx.core, primaryOf(ctx.cursors).head);
  const port = ctx.session;
  port.apply(
    jumpToBuffer(session ?? port.state, {
      windowId: port.windowId,
      cursors: ctx.cursors,
      bufferId: buffer,
      pos: to.pos,
      opened: true,
    }),
  );
}
