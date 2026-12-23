/**
 * What an engine is given besides its text and its view (`ExecutorServices`): the
 * stores the engines of one editor share, and the ports of what is around
 * the Editor (the session, the shell, the language, DevHub's commands).
 */

import type { GitLines } from "./gitLines";
import type { ShellHost, LspHost, HookEvent, StateRef } from "./context";
import type { ContentChange } from "./buffer";
import { EngineShared, type EngineCore } from "./engineCore";
import type { PendingAnswer } from "./pending";
import { OptionStore } from "./optionStore";
import type {
  SignaturePopup,
  CompletionMenu,
  Floats,
  PickerPort,
  Prompts,
  InlineSuggestions,
  LanguageFeatures,
  Languages,
  WorkspaceEdits,
} from "./languageFeatures";
import { RegisterStore } from "./registers";
import type { Registry } from "./registry";
import type { BufferId } from "./types";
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

/**
 * DevHub's commands, an extension's and the person's own, as a binding of
 * theirs runs them in the Editor (`model/keybindings.ts`): the page sends
 * them to main (`EditorBridge.runBoundCommand`). `settled` rejects with
 * what went wrong (an unknown command, one that threw), said as the
 * command's error.
 */
export interface BoundCommands {
  run(command: string, args: readonly string[]): PendingAnswer<void>;
}

/** What the executor works with besides the engine's state. */
export interface ExecutorServices {
  readonly registry: Registry;
  /** DevHub's commands, when the engine is in DevHub's page. */
  readonly commands?: BoundCommands;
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
  /** What git says of the buffer's lines (`CommandContext.gitLines`), when the engine is told. */
  readonly gitLines?: GitLines;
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
  readonly pickers?: PickerPort;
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
  | { readonly core: EngineCore; readonly services: ExecutorServices }
  | { readonly error: string }
  | undefined;

/** What the engines of one editor share (`CreateEngine.shared`). */
export type SharedServices = Pick<
  ExecutorServices,
  "registers" | "options" | "state" | "hub"
>;

/**
 * What a command line shares with the engine it was opened over: its
 * registers (`<C-r>`) and its settings; its own state and its own engines.
 */
export function lineServicesOf({
  registers,
  options,
}: Pick<SharedServices, "registers" | "options">): SharedServices {
  return { registers, options, state: new StateStore(), hub: new EditorHub() };
}
