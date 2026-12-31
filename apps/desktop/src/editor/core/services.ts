/** What an engine is given besides its text and its view. */

import type { Result } from "../../model/result";
import type { EditorError } from "../../model/vimErrors";
import type { PageId } from "../../model/ids";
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

export class StateStore {
  private readonly engine = new Map<StateRef<unknown>, unknown>();
  private readonly buffers = new Map<
    BufferId,
    Map<StateRef<unknown>, unknown>
  >();

  get<T>(ref: StateRef<T>, bufferId: BufferId): T {
    const map = this.mapFor(ref as StateRef<unknown>, bufferId);
    if (!map.has(ref as StateRef<unknown>))
      map.set(ref as StateRef<unknown>, ref.init());
    return map.get(ref as StateRef<unknown>) as T;
  }

  set<T>(ref: StateRef<T>, bufferId: BufferId, value: T): void {
    this.mapFor(ref as StateRef<unknown>, bufferId).set(
      ref as StateRef<unknown>,
      value,
    );
  }

  private mapFor(
    ref: StateRef<unknown>,
    bufferId: BufferId,
  ): Map<StateRef<unknown>, unknown> {
    if (ref.scope === "engine") return this.engine;
    const map =
      this.buffers.get(bufferId) ?? new Map<StateRef<unknown>, unknown>();
    this.buffers.set(bufferId, map);
    return map;
  }
}

/**
 * What the engines of one editor share besides the stores: the engine state Vim
 * has once (`EngineShared`), and the buffer changes, which the hooks hear once
 * per buffer, however many windows show it (`docs/editor.md` "Buffers, windows,
 * tab pages").
 */
export class EditorHub {
  readonly engines = new EngineShared();
  /** The page's: the current window's engine, if it shows the buffer. */
  fallback: (bufferId: BufferId) => EngineCore | undefined = () => undefined;
  private readonly heard = new WeakSet<ContentChange>();
  private readonly running: EngineCore[] = [];
  /** The engines whose carried cursors are not drawn yet. */
  private readonly carried = new Set<EngineCore>();
  private readonly hearers = new WeakMap<EngineCore, (e: HookEvent) => void>();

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
      this.showCarried();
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
    this.showCarried();
  }

  private showCarried(): void {
    if (this.running.length > 0) return;
    const carried = [...this.carried];
    this.carried.clear();
    for (const core of carried) core.showCursors();
  }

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

export interface ExecutorServices {
  readonly registry: Registry;
  /** DevHub's commands, for the person's bindings; without them one fails. */
  readonly commands?: BoundCommands;
  readonly registers: RegisterStore;
  readonly options: OptionStore;
  readonly state: StateStore;
  readonly hub: EditorHub;
  /** The session's window this engine is (its window options), where it is one. */
  readonly windowId: PageId | undefined;
  readonly session?: SessionHost;
  readonly shell?: ShellHost;
  readonly gitLines?: GitLines;
  readonly lsp?: LspHost;
  readonly elsewhere?: () => ServicesHandoff;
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
 * Who runs a line an Editor is given (`docs/keybindings.md` "Where it is
 * typed").
 */
export interface DevHubLines {
  owns(line: string): boolean;
  /** DevHub runs it; what it says back is the page's to show. */
  run(line: string): void;
}

/**
 * What an engine is given of its buffer's language (`languageFeatures.ts`).
 * Each has an empty default: no servers, nothing shown, the edits refused, and
 * a question an error.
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
  readonly languages?: Languages;
}

export type ServicesHandoff =
  | Result<
      { readonly core: EngineCore; readonly services: ExecutorServices },
      EditorError
    >
  | undefined;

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
