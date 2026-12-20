/**
 * The registries' executor: a resolved `Command` run through its entry with
 * the contexts of `context.ts`, and `createEngine`, which wires an `Engine`
 * to a `Registry` (`docs/editor.md` "The registries", "Multiple cursors").
 *
 * - A motion runs at every cursor (at the primary alone, and the cursors
 *   collapse to it, when it is `absolute`); a cursor where it fails stays,
 *   one where it stopped short (`partial`) moves, and the command fails
 *   only if it failed or stopped short at every cursor. In visual mode it
 *   moves the heads.
 * - An operator gets one target per cursor (`targets.ts`), overlapping
 *   ones merged, and runs once. In visual mode the targets are the
 *   selections, and the command ends visual mode (unless it starts insert
 *   mode).
 * - A text object in visual mode sets each selection to the text it gives
 *   (a linewise one makes the mode linewise, a charwise one in linewise
 *   visual mode charwise); after an operator it is the target.
 * - An action runs once with the count; an insert-mode entry once.
 *
 * Every edit of a command goes into one `Change` (`change.ts`): one batch,
 * one undo step, the cursors after.
 */

import { Change, positionAtWantX, UNRESOLVED } from "./change";
import {
  MODIFIABLE_OFF,
  type ChangeContext,
  type EditRef,
  type ExCommand,
  type ExContext,
  type ExShell,
  type ShellHost,
  type LspHost,
  type SessionPort,
  type HookContext,
  type HookEvent,
  type InsertContext,
  type InsertOptions,
  type MotionResult,
  type OperatorTarget,
  type OptionRef,
  type OptionsPort,
  type OptionValue,
  type Placement,
  type Question,
  type StateRef,
  type TextLines,
  type TextObjectContext,
  type TypedRange,
} from "./context";
import type { ContentChange, TextBuffer } from "./buffer";
import { clampPos, isVisual } from "./cursors";
import {
  CANNOT_WAIT,
  Engine,
  EngineShared,
  type EngineCore,
  type Outcome,
} from "./engine";
import {
  DEADLINE_MS,
  type Clock,
  type JumpLocation,
  type Pending,
} from "./pending";
import { actionLine, parseExLine, resolveCommand } from "./ex/dispatch";
import type { ActionLine } from "./ex/parse";
import { lastSearch, searchHistory } from "./search";
import type { CmdlineEnv } from "./cmdline";
import { OptionStore } from "./optionStore";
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
  type Pickers,
  type Prompts,
  type InlineSuggestions,
  type Language,
  type LanguageFeatures,
  type Languages,
  type WorkspaceEdits,
} from "./languageFeatures";
import { RegisterStore, type ClipboardPort } from "./registers";
import type { InsertLogItem } from "./repeat";
import type {
  Command,
  FeedPart,
  Forced,
  Keymap,
  ObjectKind,
  Target,
} from "./parser";
import { parseKeys } from "./keys";
import { keymapMode } from "./modes";
import { actionRefusal, type MotionEntry, type Registry } from "./registry";
import {
  afterGrapheme,
  blockBetween,
  blockOfCells,
  cellSpan,
  mergeTargets,
  motionTarget,
  selectionTarget,
} from "./targets";
import { graphemes, nextGrapheme, previousGrapheme, vcolOf } from "./text";
import type {
  BufferId,
  Cursor,
  CursorPlaces,
  CursorSet,
  Key,
  Mode,
  Pos,
  Range,
} from "./types";
import { comparePos, posEquals } from "./types";
import type { WindowView } from "./view";
import { addBuffer, jumpToBuffer } from "../session/buffers";
import { currentWindowId, type Session } from "../session/model";
import type { SessionHost } from "../session/host";

/** The state features keep (`defineState`): per engine, and per buffer. */
export class StateStore {
  private readonly engine = new Map<StateRef<unknown>, unknown>();
  private readonly buffers = new Map<
    BufferId,
    Map<StateRef<unknown>, unknown>
  >();

  get<T>(ref: StateRef<T>, buffer: BufferId): T {
    const map = this.mapFor(ref as StateRef<unknown>, buffer);
    if (!map.has(ref as StateRef<unknown>))
      map.set(ref as StateRef<unknown>, ref.init());
    return map.get(ref as StateRef<unknown>) as T;
  }

  set<T>(ref: StateRef<T>, buffer: BufferId, value: T): void {
    this.mapFor(ref as StateRef<unknown>, buffer).set(
      ref as StateRef<unknown>,
      value,
    );
  }

  private mapFor(
    ref: StateRef<unknown>,
    buffer: BufferId,
  ): Map<StateRef<unknown>, unknown> {
    if (ref.scope === "engine") return this.engine;
    const map =
      this.buffers.get(buffer) ?? new Map<StateRef<unknown>, unknown>();
    this.buffers.set(buffer, map);
    return map;
  }
}

/**
 * What the engines of one editor share besides the stores: the engine state
 * Vim has once (`EngineShared`: `.`, `".`, the macro being recorded) and the
 * buffer changes, which the hooks hear once per buffer (`bufferChange`),
 * however many windows show it: in the engine whose command made the
 * change, or, for a change no command made (an IME commit Monaco typed, a
 * reload), in the engine `fallback` names, else the first one told.
 */
export class EditorHub {
  readonly engines = new EngineShared();
  /** The engine a change no command made goes to (the page: the current window's, if it shows the buffer). */
  fallback: (buffer: BufferId) => EngineCore | undefined = () => undefined;
  private readonly heard = new WeakSet<ContentChange>();
  private readonly running: EngineCore[] = [];
  private readonly hearers = new WeakMap<EngineCore, (e: HookEvent) => void>();

  /** `core`'s hooks hear what is dispatched to it. */
  attach(core: EngineCore, hear: (event: HookEvent) => void): void {
    this.hearers.set(core, hear);
  }

  /** Run `f` as a command of `core`'s: the changes it makes are its. */
  during<T>(core: EngineCore, f: () => T): T {
    this.running.push(core);
    try {
      return f();
    } finally {
      this.running.pop();
    }
  }

  /**
   * A change `told` heard on its buffer: dispatched once (every engine on the
   * buffer is told the same `ContentChange`).
   */
  changed(told: EngineCore, change: ContentChange): void {
    if (this.heard.has(change)) return;
    this.heard.add(change);
    const id = told.buffer.id;
    let core: EngineCore | undefined;
    for (let i = this.running.length - 1; i >= 0 && !core; i--) {
      if (this.running[i].buffer.id === id) core = this.running[i];
    }
    core ??= this.fallback(id) ?? told;
    (this.hearers.get(core) ?? this.hearers.get(told))?.({
      type: "bufferChange",
      changes: change.changes.map((c) => ({ range: c.range, text: c.text })),
    });
  }
}

/** What the executor works with besides the engine's state. */
/**
 * DevHub's commands, an extension's and the person's own, as a binding of
 * theirs runs them in the Editor (`model/keybindings.ts`): the page sends
 * them to main (`EditorBridge.runBoundCommand`). `settled` rejects with
 * what went wrong (an unknown command, one that threw), said as the
 * command's error.
 */
export interface BoundCommands {
  run(command: string, args: readonly string[]): Pending<void>;
}

/**
 * The global layers of the settings, main's (`OptionStore.setLayers`): a
 * run-time value set here is told to main, which gives it to every page;
 * `persist` writes `settings.toml` as the Settings window does.
 */
export interface GlobalSettings {
  /** The run-time value, global or (`language`) that language's. */
  setRun(name: string, value: OptionValue | undefined, language?: string): void;
  persist(
    name: string,
    value: OptionValue | undefined,
    language?: string,
  ): Promise<void>;
}

export interface Services {
  readonly registry: Registry;
  /** DevHub's commands, when the engine is in DevHub's page. */
  readonly commands?: BoundCommands;
  /** Main's global settings layers, when the engine is in DevHub's page. */
  readonly settings?: GlobalSettings;
  readonly registers: RegisterStore;
  readonly options: OptionStore;
  readonly state: StateStore;
  readonly hub: EditorHub;
  /** The session's window this engine is (its window options); 0 without one. */
  readonly window: number;
  /** The editor's session (`ChangeContext.session`), when the engine has one. */
  readonly session?: SessionHost;
  /** The shell (`ExContext.shell`), when the engine has one. */
  readonly shell?: ShellHost;
  /** The Workspace's language servers (`ExContext.lsp`), when the engine has them. */
  readonly lsp?: LspHost;
  /** Where the rest of an ex line goes after a window change (`CreateEngine.elsewhere`). */
  readonly elsewhere?: () => ServicesHandoff;
  /** The language ports (`CreateEngine.languages` and the rest), when the engine has them. */
  readonly language?: LanguagePorts;
  /** The buffer is never changed (`CreateEngine.readOnly`). */
  readonly readOnly?: boolean;
  /** The command line's history (`CreateEngine.commandHistory`); none: empty. */
  readonly commandHistory?: () => readonly string[];
  /** DevHub's lines (`CreateEngine.devhub`); none: every line is the Editor's. */
  readonly devhub?: DevHubLines;
}

/**
 * Who runs a line an Editor is given (`docs/keybindings.md` "Who runs a
 * line"): a line whose head names DevHub's command is DevHub's, whichever
 * way it came — typed, `@:`, fed by a mapping or `:normal`.
 */
export interface DevHubLines {
  /** The line's head names DevHub's command (`whoRuns`). */
  owns(line: string): boolean;
  /** DevHub runs it; what it says back is the page's to show. */
  run(line: string): void;
}

/**
 * What an engine is given of its buffer's language (
 * `languageFeatures.ts`): each has an empty default.
 */
export interface LanguagePorts {
  /** The facts of a language by id (`CommandContext.language`); default: the id alone. */
  readonly languages?: Languages;
  /** The buffer's language servers (`CommandContext.features`); default: none. */
  readonly features?: LanguageFeatures;
  /** The page's float (`CommandContext.floats`); default: none shown. */
  readonly floats?: Floats;
  /** The page's pickers (`CommandContext.pickers`); default: none. */
  readonly pickers?: Pickers;
  /** DevHub's quick pick (`CommandContext.prompts`); default: none (asking is an error). */
  readonly prompts?: Prompts;
  /** The page's edit applier (`ChangeContext.edits`); default: refused. */
  readonly edits?: WorkspaceEdits;
  /** The window's ghost text (`InsertContext.inline`); default: never shown. */
  readonly inline?: InlineSuggestions;
  /** The window's completion menu (`InsertContext.menu`); default: never visible. */
  readonly menu?: CompletionMenu;
  /** The window's signature help (`InsertContext.signature`); default: never shown. */
  readonly signature?: SignaturePopup;
}

/** The new current window's engine and services, or why the rest cannot run (`Handoff`). */
export type ServicesHandoff =
  | { readonly core: EngineCore; readonly services: Services }
  | { readonly error: string }
  | undefined;

interface RunInit {
  readonly command: Command;
  readonly operator?: string;
  readonly forced?: Forced;
  readonly objectKind?: ObjectKind;
  readonly exCommand?: ExCommand;
}

/** How deep `runEx` is, per engine: a command that asks runs only from a typed line's own (1). */
const exDepth = new WeakMap<EngineCore, number>();

/** One command's context: every context of `context.ts` at once. */
/** A pane command while another one's answer is awaited (`:g` splitting per line). */
export const PANE_WAITS =
  "E: ペーンのコマンドの応答を待っている間は、次のペーンのコマンドを実行できません";

class Run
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
  change: Change;
  failed = false;
  jumped = false;
  modeAfter: "normal" | "visual" | "visualLine" | "visualBlock" | undefined;
  /** The operator this command runs, which the mode hook hears it changed the mode. */
  modeBy: string | undefined;
  insertAfter: InsertOptions | undefined;

  constructor(
    readonly core: EngineCore,
    readonly services: Services,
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
    this.change = new Change(core.buffer, core.cursors);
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
    return this.core.view.insert;
  }

  option<T extends OptionValue>(ref: OptionRef<T>): T {
    return this.services.options.get(
      ref.name,
      this.core.buffer,
      this.services.window,
    ) as T;
  }
  get options(): OptionsPort {
    const { options, window, settings } = this.services;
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
      resolve: (name) => options.resolve(known(name).name, buffer, window),
      set: (name, value, scope) => {
        const refused = options.set(
          known(name).name,
          value,
          scope,
          buffer,
          window,
        );
        if (refused === undefined && scope === "global")
          settings?.setRun(name, value);
        if (refused === undefined && scope === "language")
          settings?.setRun(name, value, options.languageOf(buffer));
        return refused;
      },
      persist: (name, value, scope) => {
        if (settings === undefined)
          return Promise.reject(
            new Error("ここには設定ファイルがないため、書き込めません"),
          );
        const why =
          value === undefined ? undefined : options.refusal(name, value, scope);
        if (why !== undefined) return Promise.reject(new Error(why));
        return settings.persist(
          known(name).name,
          value,
          scope === "language" ? options.languageOf(buffer) : undefined,
        );
      },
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
  get floats(): Floats {
    return this.services.language?.floats ?? noFloats;
  }
  get prompts(): Prompts {
    return this.services.language?.prompts ?? noPrompts;
  }
  get pickers(): Pickers {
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
        if (step.error !== undefined) this.error(step.error);
        else if (step.beep === true) this.fail();
        else if (step.message !== undefined) this.message(step.message);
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
  jumpTo(to: JumpLocation): void {
    jumpTo(this, to);
  }
  runEx(line: string): boolean {
    // A command waits (`2@:` after the first waited): the line goes on after
    // it, typed, as the rest of a macro does.
    if (this.core.suspended) {
      return this.feedKeys([
        ":",
        "<C-u>",
        ...graphemes(line).map((g) => g.text),
        "<CR>",
      ]);
    }
    const devhub = this.services.devhub;
    if (devhub?.owns(line)) {
      devhub.run(line);
      return true;
    }
    // What this command did so far goes first, so the ex command sees it.
    finish(this, this.core);
    const action = actionLine(line);
    if (action !== undefined) return this.pressAction(action);
    const depth = (exDepth.get(this.core) ?? 0) + 1;
    exDepth.set(this.core, depth);
    let ok: boolean;
    try {
      ok = this.runLine(line, depth);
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
    const name = `${action.kind}:${action.id}`;
    const { registry } = this.services;
    const entry =
      action.kind === "action"
        ? registry.findAction(action.id)
        : registry.findAlias(action.id);
    if (entry === undefined)
      return fail(`E492: そのコマンドはありません: ${name}`);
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
  private runLine(line: string, depth: number): boolean {
    const commands = parseExLine(line, this.services.registry);
    return this.runCommands(this.core, this.services, line, commands, 0, depth);
  }
  /**
   * The commands of a line from `from` on, in `core` (one undo step there).
   * After one that changed the current window (`:sp | s/a/b/`, `:e other |
   * normal dd`) the rest runs in the new window's engine (`elsewhere`).
   */
  private runCommands(
    core: EngineCore,
    services: Services,
    line: string,
    commands: ReturnType<typeof parseExLine>,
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
          core.feedKeys([
            ":",
            "<C-u>",
            ...graphemes(rest).map((g) => g.text),
            "<CR>",
          ]);
          return true;
        }
      }
      return true;
    });
  }
  ask(question: Question, answer: (ctx: ExContext, key: Key) => void): boolean {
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
    pending: Pending<T>,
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
  enterMode(mode: "normal" | "visual" | "visualLine" | "visualBlock"): void {
    this.modeAfter = mode;
  }
  startInsert(options: InsertOptions = {}): void {
    this.insertAfter = options;
  }
  breakUndo(): void {
    this.core.buffer.pushStackElement();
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
function modifiable(core: EngineCore, services: Services): boolean {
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
  const inInsert = core.mode === "insert" || core.mode === "replace";
  const starts = run.insertAfter !== undefined && !inInsert;
  if (run.change.edits.length === 0 && !starts) return;
  if (modifiable(core, run.services)) return;
  run.error(MODIFIABLE_OFF);
  run.change = new Change(core.buffer, core.cursors);
  if (starts) {
    run.insertAfter = undefined;
    if (isVisual(core.mode)) run.modeAfter ??= "normal";
  }
}

/** Apply what a run collected: the edits, the cursors, the mode; then the jump. */
function finish(run: Run, core: EngineCore): void {
  refuseChanges(run, core);
  const target: Mode = run.insertAfter
    ? run.insertAfter.replace
      ? "replace"
      : "insert"
    : (run.modeAfter ?? core.mode);
  if (run.jumped) emitJump(core, run.cursors);
  const inInsert = (m: Mode) => m === "insert" || m === "replace";
  const startsInsert = run.insertAfter !== undefined && !inInsert(core.mode);
  if (run.change.touched) {
    const edits = run.change.edits.length > 0;
    // One command, one undo step: closed before it, and after it unless an
    // insert goes on with it (the insert's <Esc> closes it).
    if (edits && !inInsert(core.mode)) core.undoStop();
    const applied = run.change.apply(target);
    if (edits && !inInsert(target)) core.undoStop();
    switchMode(core, target, run.modeBy);
    let set = applied.set;
    if (applied.atX.length > 0) {
      const cursors = [...set.cursors];
      for (const { index, x } of applied.atX) {
        const c = cursors[index];
        const head = clampPos(
          core.buffer,
          positionAtWantX(core.view, c.head.lineNumber, x),
          target,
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
    core.beginInsert(
      options,
      before &&
        ((repetition) => {
          const again = new Run(core, run.services, {
            command: run.commandOf,
          });
          before(again, repetition);
          if (!again.change.touched) {
            core.setCursors(core.placesToSet(core.view.insert.cursors()));
          }
          finish(again, core);
        }),
    );
  }
  run.insertAfter = undefined;
  // A second finish (after runEx) has nothing left to do.
  run.change = new Change(core.buffer, core.cursors);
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

function emitJump(core: EngineCore, before: CursorSet): void {
  core.emit({ type: "jump", from: before.cursors[before.primary].head });
}

/** Curswant measured where it was left to be. */
function resolveWantX(core: EngineCore, set: CursorSet): CursorSet {
  return {
    ...set,
    cursors: set.cursors.map((c) =>
      typeof c.wantX === "number" && Number.isNaN(c.wantX)
        ? { ...c, wantX: core.view.xOf(c.head) }
        : c,
    ),
  };
}

function normaliseResult(result: Pos | MotionResult): MotionResult {
  return "pos" in result ? result : { pos: result };
}

function isAbsolute(entry: MotionEntry, count: number | undefined): boolean {
  return typeof entry.absolute === "function"
    ? entry.absolute(count)
    : (entry.absolute ?? false);
}

// ---- the command kinds -------------------------------------------------------

function runMotion(
  command: Extract<Command, { kind: "motion" }>,
  core: EngineCore,
  services: Services,
): Outcome {
  const entry = services.registry.motion(command.id);
  const run = new Run(core, services, { command });
  const count = command.count ?? 1;
  const visual = isVisual(core.mode);
  const set = core.cursors;
  const absolute = isAbsolute(entry, command.count);
  const indices = absolute ? [set.primary] : set.cursors.map((_, i) => i);
  const moved: (Cursor | undefined)[] = set.cursors.map(() => undefined);
  const deferred = new Map<number, Pending<JumpLocation>>();
  let succeeded = false;
  for (const i of indices) {
    const cursor = set.cursors[i];
    const raw = entry.run(run, cursor, count);
    if (raw === undefined) continue;
    const result = normaliseResult(raw);
    if (result.defer !== undefined) {
      deferred.set(i, result.defer);
      continue;
    }
    if (result.buffer !== undefined && result.buffer !== core.buffer.id) {
      return jumpToOtherBuffer(entry, result, run, core);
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
    moved[i] = { head, anchor: visual ? cursor.anchor : head, wantX };
  }
  if (deferred.size > 0) return deferMotion(entry, deferred, run, core);
  if (run.failed || moved.every((m) => m === undefined))
    return { failed: true };
  const primary = set.cursors[set.primary];
  const newPrimary = moved[set.primary];
  if (
    (entry.jump || run.jumped) &&
    newPrimary &&
    !posEquals(newPrimary.head, primary.head)
  ) {
    emitJump(core, set);
  }
  if (absolute) {
    core.setCursors({ cursors: [moved[set.primary] as Cursor], primary: 0 });
  } else {
    core.setCursors({
      cursors: set.cursors.map((c, i) => moved[i] ?? c),
      primary: set.primary,
    });
  }
  return { failed: !succeeded };
}

/** A motion's result in another buffer (`MotionResult.buffer`): the jump, then the window shows it. */
function jumpToOtherBuffer(
  entry: MotionEntry,
  result: MotionResult,
  run: Run,
  core: EngineCore,
): Outcome {
  const buffer = result.buffer as BufferId;
  if (!isAbsolute(entry, run.count) || isVisual(core.mode)) {
    throw new Error(
      `execute: motion ${entry.id} went to another buffer, but it is not absolute or this is visual mode`,
    );
  }
  if (run.failed) return { failed: true };
  if (entry.jump || run.jumped) emitJump(core, core.cursors);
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

/**
 * A motion whose answer comes later (`MotionResult.defer`): the primary's
 * (or the first) is waited for, the others cancelled; then one cursor
 * jumps there.
 */
function deferMotion(
  entry: MotionEntry,
  deferred: ReadonlyMap<number, Pending<JumpLocation>>,
  run: Run,
  core: EngineCore,
): Outcome {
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

/** A deferred motion's jump: one cursor at `to`, in this buffer or the one it names. */
function jumpTo(ctx: Run, to: JumpLocation): void {
  let buffer = to.buffer;
  let session: Session | undefined;
  if (to.file !== undefined) {
    // A container file opens as one: its own buffer, marked.
    const added = addBuffer(
      ctx.session.state,
      to.file.path,
      to.file.on === "toolchain" ? "toolchain" : undefined,
    );
    buffer = added.buffer;
    session = added.session;
  }
  if (buffer === undefined || buffer === ctx.buffer.id) {
    ctx.markJump();
    ctx.placeCursors([to.pos], 0);
    return;
  }
  // As `MotionResult.buffer`: the jump is heard here, then the window shows it.
  emitJump(ctx.core, ctx.cursors);
  const port = ctx.session;
  port.apply(
    jumpToBuffer(session ?? port.state, {
      window: port.window,
      cursors: ctx.cursors,
      buffer,
      pos: to.pos,
    }),
  );
}

/** The last position a visual selection covers when it ends just before `end`. */
function lastCovered(core: EngineCore, start: Pos, end: Pos): Pos {
  if (comparePos(end, start) <= 0) return start;
  if (end.column === 1) {
    const line = end.lineNumber - 1;
    return { lineNumber: line, column: core.buffer.getLineMaxColumn(line) };
  }
  const text = core.buffer.getLineContent(end.lineNumber);
  return {
    lineNumber: end.lineNumber,
    column: previousGrapheme(text, end.column - 1) + 1,
  };
}

function runVisualTextObject(
  command: Extract<Command, { kind: "textObject" }>,
  core: EngineCore,
  services: Services,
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
    // A selection whose head is before its anchor, extended backward by an
    // object that keeps the direction: its head stays at the start.
    const backward =
      entry.keepsDirection === true &&
      comparePos(cursor.head, cursor.anchor) < 0;
    let first: Pos;
    let last: Pos;
    if (range.type === "line") {
      linewise = true;
      first = { lineNumber: range.startLine, column: 1 };
      last = {
        lineNumber: range.endLine,
        column: core.buffer.getLineMaxColumn(range.endLine),
      };
    } else {
      first = {
        lineNumber: range.range.startLineNumber,
        column: range.range.startColumn,
      };
      last = lastCovered(core, first, {
        lineNumber: range.range.endLineNumber,
        column: range.range.endColumn,
      });
    }
    return {
      anchor: backward ? last : first,
      head: backward ? first : last,
      wantX: UNRESOLVED as number | "eol",
    };
  });
  if (run.failed || cursors.every((c) => c === undefined))
    return { failed: true };
  // A linewise object makes the mode linewise, a charwise one charwise
  // (`Viw`, as Vim's current_word and current_block set 'v').
  if (linewise && core.mode === "visual") core.setMode("visualLine");
  else if (!linewise && core.mode === "visualLine") core.setMode("visual");
  core.setCursors(
    resolveWantX(core, {
      cursors: set.cursors.map((c, i) => cursors[i] ?? c),
      primary: set.primary,
    }),
  );
  return { failed: false };
}

/** One target at each cursor, by the target kind. */
function targetsOf(
  command: Extract<Command, { kind: "operator" }>,
  run: Run,
  core: EngineCore,
  services: Services,
): OperatorTarget[] {
  const target: Target = command.target;
  const set = core.cursors;
  const count = command.count ?? 1;
  const tabSize = core.buffer.getOptions().tabSize;
  const out: OperatorTarget[] = [];
  const push = (
    range: TypedRange | undefined,
    cursor: number,
    extra: Partial<OperatorTarget> = {},
  ) => {
    if (range) out.push({ ...range, cursor, ...extra } as OperatorTarget);
  };
  switch (target.kind) {
    case "selection": {
      const mode = core.mode;
      if (!isVisual(mode))
        throw new Error("execute: a selection target outside visual mode");
      set.cursors.forEach((c, i) =>
        push(
          selectionTarget(
            core.buffer,
            c.anchor,
            c.head,
            mode as "visual" | "visualLine" | "visualBlock",
            tabSize,
            c.wantX === "eol",
          ),
          i,
          { visual: true },
        ),
      );
      break;
    }
    case "amount":
      set.cursors.forEach((c, i) =>
        push(amountTarget(core, c.head, target, tabSize), i, { visual: true }),
      );
      break;
    case "line":
      set.cursors.forEach((c, i) => {
        const last = Math.min(
          c.head.lineNumber + count - 1,
          core.buffer.getLineCount(),
        );
        push({ type: "line", startLine: c.head.lineNumber, endLine: last }, i, {
          doubled: true,
        });
      });
      break;
    case "motion": {
      const entry = services.registry.motion(target.id);
      const motionRun = new Run(core, services, {
        command,
        operator: command.id,
        forced: target.forced,
      });
      const indices = isAbsolute(entry, command.count)
        ? [set.primary]
        : set.cursors.map((_, i) => i);
      for (const i of indices) {
        const cursor = set.cursors[i];
        const raw = entry.run(motionRun, cursor, count);
        if (raw === undefined) continue;
        const result = normaliseResult(raw);
        if (result.defer !== undefined) {
          result.defer.cancel();
          throw new Error(
            `execute: motion ${entry.id} deferred after the operator ${command.id}`,
          );
        }
        if (result.buffer !== undefined && result.buffer !== core.buffer.id) {
          throw new Error(
            `execute: motion ${entry.id} went to another buffer after the operator ${command.id}`,
          );
        }
        // Stopped short: Vim's beep cancels the operator at this cursor.
        if (result.partial === true) continue;
        push(
          motionTarget(
            core.buffer,
            cursor.head,
            result.pos,
            result.type ?? entry.type,
            target.forced,
            tabSize,
            result.noExclusiveAdjust === true,
          ),
          i,
          {
            motion: entry.id,
            ...(entry.numbered ? { numbered: true } : {}),
            ...(target.forced ? { forced: target.forced } : {}),
          },
        );
      }
      if (motionRun.failed) run.failed = true;
      if (motionRun.jumped || entry.jump) run.markJump();
      break;
    }
    case "textObject": {
      const entry = services.registry.textObject(target.id);
      const objectRun = new Run(core, services, {
        command,
        operator: command.id,
        forced: target.forced,
        objectKind: target.objectKind,
      });
      set.cursors.forEach((cursor, i) => {
        const range = entry.run(objectRun, cursor, count, target.objectKind);
        if (!range) return;
        push(
          forceObject(core, range, target.forced, tabSize),
          i,
          target.forced ? { forced: target.forced } : {},
        );
      });
      if (objectRun.failed) run.failed = true;
      break;
    }
  }
  return out;
}

/** A visual operator's command as `.` repeats it: the amount the primary selection covered. */
function amountOf(
  core: EngineCore,
  command: Extract<Command, { kind: "operator" }>,
): Command {
  const mode = core.mode as "visual" | "visualLine" | "visualBlock";
  const c = core.cursors.cursors[core.cursors.primary];
  const [start, end] =
    comparePos(c.anchor, c.head) <= 0 ? [c.anchor, c.head] : [c.head, c.anchor];
  const lines = end.lineNumber - start.lineNumber;
  let columns: number;
  if (mode === "visualBlock") {
    // The block's width in cells, from its corners (a short line between
    // them does not narrow it).
    const tabSize = core.buffer.getOptions().tabSize;
    const a = cellSpan(core.buffer, c.anchor, tabSize);
    const b = cellSpan(core.buffer, c.head, tabSize);
    columns = Math.max(a.end, b.end) - Math.min(a.start, b.start);
    if (c.wantX === "eol") {
      return {
        ...command,
        target: { kind: "amount", mode, lines, columns, toEol: true },
      };
    }
  } else if (lines === 0) {
    const text = core.buffer.getLineContent(start.lineNumber);
    columns =
      graphemes(text.slice(start.column - 1, end.column - 1)).length + 1;
  } else {
    columns = end.column;
  }
  return { ...command, target: { kind: "amount", mode, lines, columns } };
}

/** The same amount of text from `head`, for `.` after a visual operator. */
function amountTarget(
  core: EngineCore,
  head: Pos,
  amount: Extract<Target, { kind: "amount" }>,
  tabSize: number,
): TypedRange {
  const last = Math.min(
    head.lineNumber + amount.lines,
    core.buffer.getLineCount(),
  );
  if (amount.mode === "visualLine") {
    return { type: "line", startLine: head.lineNumber, endLine: last };
  }
  if (amount.mode === "visualBlock") {
    const left = vcolOf(
      core.buffer.getLineContent(head.lineNumber),
      head.column - 1,
      tabSize,
    );
    return blockOfCells(
      core.buffer,
      head.lineNumber,
      last,
      left,
      left + amount.columns,
      tabSize,
      amount.toEol === true,
    );
  }
  let end: Pos;
  if (amount.lines === 0) {
    // The start of the `columns`th grapheme from the head, or of the last.
    const text = core.buffer.getLineContent(head.lineNumber);
    let at = head.column - 1;
    for (let k = 1; k < amount.columns && at < text.length; k++) {
      const next = nextGrapheme(text, at);
      if (next >= text.length) break;
      at = next;
    }
    end = { lineNumber: head.lineNumber, column: at + 1 };
  } else {
    const max = core.buffer.getLineMaxColumn(last);
    end = {
      lineNumber: last,
      column: Math.min(amount.columns, Math.max(1, max - 1)),
    };
  }
  return selectionTarget(core.buffer, head, end, "visual", tabSize, false);
}

/** A text object's range under a forced motion (`dVip` is as `dip`; `dvj`-like forcing of objects). */
function forceObject(
  core: EngineCore,
  range: TypedRange,
  forced: Forced | undefined,
  tabSize: number,
): TypedRange {
  if (forced === undefined || range.type === "block") return range;
  if (forced === "V") {
    return range.type === "line"
      ? range
      : {
          type: "line",
          startLine: range.range.startLineNumber,
          endLine: range.range.endLineNumber,
        };
  }
  const start: Pos =
    range.type === "line"
      ? { lineNumber: range.startLine, column: 1 }
      : {
          lineNumber: range.range.startLineNumber,
          column: range.range.startColumn,
        };
  const end: Pos =
    range.type === "line"
      ? afterGrapheme(core.buffer, {
          lineNumber: range.endLine,
          column: core.buffer.getLineMaxColumn(range.endLine),
        })
      : {
          lineNumber: range.range.endLineNumber,
          column: range.range.endColumn,
        };
  if (forced === "<C-v>")
    return blockBetween(
      core.buffer,
      start,
      lastCovered(core, start, end),
      tabSize,
    );
  return range.type === "line"
    ? {
        type: "char",
        range: {
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
        },
      }
    : range;
}

function runOperator(
  command: Extract<Command, { kind: "operator" }>,
  core: EngineCore,
  services: Services,
): Outcome {
  const entry = services.registry.operator(command.id);
  const run = new Run(core, services, { command });
  run.modeBy = command.id;
  const targets = mergeTargets(targetsOf(command, run, core, services));
  if (targets.length === 0 || run.failed) {
    if (isVisual(core.mode)) core.setMode("done", command.id);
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
  const record =
    command.target.kind === "selection" ? amountOf(core, command) : undefined;
  finish(run, core);
  return {
    failed: run.failed,
    repeatable: entry.repeatable ?? true,
    record,
  };
}

function runAction(
  command: Extract<Command, { kind: "action" }>,
  core: EngineCore,
  services: Services,
): Outcome {
  const entry = services.registry.action(command.id);
  const run = new Run(core, services, { command });
  entry.run(run, command.count ?? 1);
  finish(run, core);
  return { failed: run.failed, repeatable: entry.repeatable ?? false };
}

function runInsert(
  command: Extract<Command, { kind: "insert" }>,
  core: EngineCore,
  services: Services,
): Outcome {
  const entry = services.registry.insertAction(command.id);
  const run = new Run(core, services, { command });
  entry.run(run);
  // In insert mode Monaco's cursors are the authority: take where its
  // primitives left them, unless the entry placed them itself.
  if (
    !run.change.touched &&
    (core.mode === "insert" || core.mode === "replace")
  ) {
    core.setCursors(core.placesToSet(core.view.insert.cursors()));
  }
  finish(run, core);
  return { failed: run.failed };
}

/** Run a resolved command through its entry. */
export function execute(
  command: Command,
  core: EngineCore,
  services: Services,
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
 * commands run by DevHub (`Services.commands`), each part after the one
 * before is done; a command waits as a choice of the person's does (no
 * deadline: a command of theirs may ask them something).
 */
function runFeed(
  command: Extract<Command, { kind: "feed" }>,
  core: EngineCore,
  services: Services,
): Outcome {
  const run = new Run(core, services, { command });
  feedParts(run, command.parts, services);
  finish(run, core);
  return { failed: run.failed };
}

function feedParts(
  ctx: ChangeContext,
  parts: readonly FeedPart[],
  services: Services,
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
        `E: ${part.command} は DevHub のコマンドです。ここでは実行できません`,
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

/** The contexts of a hook: reading, options and state. */
function hookContext(core: EngineCore, services: Services): HookContext {
  return {
    buffer: core.buffer,
    view: core.view,
    mode: core.mode,
    cursors: core.cursors,
    option: <T extends OptionValue>(ref: OptionRef<T>) =>
      services.options.get(ref.name, core.buffer, services.window) as T,
    get: <T>(ref: StateRef<T>) => services.state.get(ref, core.buffer.id),
    set: <T>(ref: StateRef<T>, value: T) =>
      services.state.set(ref, core.buffer.id, value),
    features: services.language?.features ?? noLanguageFeatures,
    menu: services.language?.menu ?? noCompletionMenu,
    signature: services.language?.signature ?? noSignaturePopup,
    inline: services.language?.inline ?? noInlineSuggestions,
  };
}

export interface CreateEngine {
  readonly buffer: TextBuffer;
  readonly view: WindowView;
  readonly registry: Registry;
  /**
   * The keymap: the registry's with the person's bindings
   * (`Registry.withBindings`, `PersonKeymap`); default: the registry's.
   */
  readonly keymap?: Keymap;
  /** DevHub's commands, for the person's bindings (`Services.commands`); without them one fails. */
  readonly commands?: BoundCommands;
  /** Main's global settings layers (`Services.settings`); without them a global value is this engine's alone and `--persist` fails. */
  readonly settings?: GlobalSettings;
  /**
   * The buffer is never changed, session or not: a page's `codeView` or
   * `diffView` (`core/view/mode.ts`). Every change is refused with
   * E21, as for the session's read-only buffers.
   */
  readonly readOnly?: boolean;
  readonly cursors?: CursorPlaces;
  readonly mode?: Mode;
  /** The system clipboard (`"+`, `"*`); without one those registers throw. */
  readonly clipboard?: ClipboardPort;
  /** The buffer's file name (`"%`). */
  readonly fileName?: () => string | undefined;
  /** The editor's session (`ChangeContext.session`); without one, reading it throws. */
  readonly session?: SessionHost;
  /** The shell (`ExContext.shell`); without one, reading it throws. */
  readonly shell?: ShellHost;
  /** The Workspace's language servers (`ExContext.lsp`); without them, reading it throws. */
  readonly lsp?: LspHost;
  /**
   * After a command changed the current window, where the rest of fed keys
   * and of an ex line go (the page: the new current window's engine,
   * mounted for it); without it they stay in this engine.
   */
  readonly elsewhere?: () => ServicesHandoff;
  /** The session's window this engine is: its window options (default 0). */
  readonly window?: number;
  /** The timers of a wait's deadline and busy status (`EngineOptions.clock`); default: none fires. */
  readonly clock?: Clock;
  /** How a later answer enters the engine (`EngineOptions.wake`); default: at once. */
  readonly wake?: (f: () => void) => void;
  /** The buffer's language facts and servers, the window's ghost text and menu. */
  readonly language?: LanguagePorts;
  /**
   * The stores the engines of one editor share (the page's windows: a yank
   * in one is put in another, an option set in one holds in all). Without
   * them, `clipboard` and `fileName` make this engine's own.
   */
  readonly shared?: SharedServices;
  /** DevHub's lines (`Services.devhub`); without them every line is the Editor's. */
  readonly devhub?: DevHubLines;
  /** The command line's history, the window's (`Services.commandHistory`): what `:<Up>` in fed keys reads. */
  readonly commandHistory?: () => readonly string[];
}

/** What a command line reads: the histories and the registers of `services` (`cmdline.ts`). */
export function cmdlineEnv(
  services: Pick<Services, "registers" | "state" | "commandHistory">,
  buffer: TextLines,
): CmdlineEnv {
  return {
    history: (kind) =>
      kind === ":"
        ? (services.commandHistory?.() ?? [])
        : services.state.get(searchHistory, buffer.id),
    register: (name) => {
      if (!services.registers.isValid(name)) return undefined;
      const value = services.registers.get(name);
      if (!value) return undefined;
      const text = value.values.map((v) => v.join("\n")).join("\n");
      return value.type === "line" ? `${text}\n` : text;
    },
  };
}

/** What the engines of one editor share (`CreateEngine.shared`). */
export type SharedServices = Pick<
  Services,
  "registers" | "options" | "state" | "hub"
>;

/** An engine over `buffer` and `view` that runs `registry`'s entries. */
export function createEngine(init: CreateEngine): {
  engine: Engine;
  services: Services;
} {
  const wired: { core?: EngineCore } = {};
  const services: Services = {
    registry: init.registry,
    commands: init.commands,
    settings: init.settings,
    ...(init.shared ?? {
      hub: new EditorHub(),
      registers: new RegisterStore(init.clipboard, {
        lastInserted: () => wired.core?.lastInserted,
        fileName: () => init.fileName?.(),
        lastSearch: () =>
          wired.core &&
          services.state.get(lastSearch, wired.core.buffer.id)?.pattern,
      }),
      options: new OptionStore(init.registry),
      state: new StateStore(),
    }),
    session: init.session,
    shell: init.shell,
    lsp: init.lsp,
    elsewhere: init.elsewhere,
    window: init.window ?? 0,
    language: init.language,
    readOnly: init.readOnly,
    devhub: init.devhub,
    commandHistory: init.commandHistory,
  };
  const hear = (event: HookEvent) => {
    const core = wired.core;
    if (!core) return;
    for (const hook of services.registry.hooks(event.type)) {
      hook.run(hookContext(core, services), event as never);
    }
  };
  const engine = new Engine({
    buffer: init.buffer,
    view: init.view,
    keymap: init.keymap ?? init.registry.keymap,
    execute: (command, c) =>
      services.hub.during(c, () => execute(command, c, services)),
    option: (name) =>
      services.options.has(name)
        ? services.options.get(name, init.buffer, services.window)
        : undefined,
    menuShown: () => services.language?.menu?.visible() ?? false,
    cursors: init.cursors,
    mode: init.mode,
    listener: hear,
    cmdlineEnv: cmdlineEnv(services, init.buffer),
    shared: services.hub.engines,
    elsewhere: () => {
      const there = init.elsewhere?.();
      return there === undefined || "error" in there ? there : there.core;
    },
    clock: init.clock,
    wake: init.wake,
  });
  wired.core = engine;
  services.hub.attach(engine, hear);
  init.buffer.onDidChangeContent((change) => {
    services.hub.changed(engine, change);
  });
  return { engine, services };
}
