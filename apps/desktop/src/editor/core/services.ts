/**
 * What an engine is given besides its text and its view (`ExecutorServices`): the
 * stores the engines of one editor share, and the ports of what is around
 * the Editor (the session, the shell, the language, DevHub's commands).
 */

import type { EditorFailure } from "../../model/vimErrors";
import type { WindowId } from "../../model/editorIds";
import type { GitLines } from "./gitLines";
import type {
  ShellHost,
  LspHost,
  HookEvent,
  StateRef,
  ChangeContext,
  InsertContext,
} from "./context";
import type { ContentChange } from "./buffer";
import { EngineShared, type EngineCore } from "./engineCore";
import type { PendingAnswer } from "./pending";
import { OptionStore } from "./optionStore";
import type { Languages } from "./languageFeatures";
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
  /** The engines whose carried cursors are not drawn yet. */
  private readonly carried = new Set<EngineCore>();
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
      if (this.running.length === 0) this.showCarried();
    }
  }

  /**
   * A change `told` heard on its buffer (every engine on the buffer is told
   * the same `ContentChange`): dispatched once, and the cursors of each
   * engine that did not make it carried through it. They are drawn once the
   * command that is running is done.
   */
  changed(told: EngineCore, change: ContentChange): void {
    const maker = this.makerOf(told);
    if (!this.heard.has(change)) {
      this.heard.add(change);
      (this.hearers.get(maker) ?? this.hearers.get(told))?.({
        type: "bufferChange",
        changes: change.changes.map((c) => ({ range: c.range, text: c.text })),
      });
    }
    if (maker === told) return;
    told.carryCursors(change.changes);
    this.carried.add(told);
    if (this.running.length === 0) this.showCarried();
  }

  private showCarried(): void {
    const carried = [...this.carried];
    this.carried.clear();
    for (const core of carried) core.showCarried();
  }

  /** The engine a change on `told`'s buffer is of. */
  private makerOf(told: EngineCore): EngineCore {
    const id = told.buffer.id;
    let core: EngineCore | undefined;
    for (let i = this.running.length - 1; i >= 0 && !core; i--) {
      if (this.running[i].buffer.id === id) core = this.running[i];
    }
    return core ?? this.fallback(id) ?? told;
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
  /** DevHub's commands, for the person's bindings; without them one fails. */
  readonly commands?: BoundCommands;
  readonly registers: RegisterStore;
  readonly options: OptionStore;
  readonly state: StateStore;
  readonly hub: EditorHub;
  /** The session's window this engine is (its window options); 0 without one. */
  readonly window: WindowId;
  /** The editor's session (`ChangeContext.session`); without one, reading it throws. */
  readonly session?: SessionHost;
  /** The shell (`ExContext.shell`); without one, reading it throws. */
  readonly shell?: ShellHost;
  /** What git says of the buffer's lines (`CommandContext.gitLines`); without it, that git does not follow the file. */
  readonly gitLines?: GitLines;
  /** The Workspace's language servers (`ExContext.lsp`); without them, reading it throws. */
  readonly lsp?: LspHost;
  /**
   * After a command changed the current window, where the rest of fed keys
   * and of an ex line go (the page: the new current window's engine,
   * mounted for it); without it they stay in this engine.
   */
  readonly elsewhere?: () => ServicesHandoff;
  /** The buffer's language facts and servers, the window's ghost text and menu. */
  readonly language?: LanguagePorts;
  /**
   * The buffer is never changed, session or not: a page's `codeView` or
   * `diffView` (`core/view/mode.ts`). Every change is refused with
   * E21, as for the session's read-only buffers.
   */
  readonly readOnly?: boolean;
  /** The command line's history, the window's: what `:<Up>` in fed keys reads; none: empty. */
  readonly commandHistory?: () => readonly string[];
  /** DevHub's lines; none: every line is the Editor's. */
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
 * `languageFeatures.ts`), as its commands are. Each has an empty default: no
 * servers, nothing shown, the edits refused, and a question an error.
 */
export interface LanguagePorts
  extends Partial<
    Pick<
      InsertContext & Pick<ChangeContext, "edits">,
      | "features"
      | "floats"
      | "pickers"
      | "prompts"
      | "edits"
      | "inline"
      | "menu"
      | "signature"
    >
  > {
  /** The facts of a language by id (`CommandContext.language`); default: the id alone. */
  readonly languages?: Languages;
}

/** The new current window's engine and services, or why the rest cannot run (`Handoff`). */
export type ServicesHandoff =
  | { readonly core: EngineCore; readonly services: ExecutorServices }
  | EditorFailure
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
