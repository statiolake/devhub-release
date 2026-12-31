import { aWindow } from "./tree.testKit";
/**
 * The harness of the feature tests: `vim("he|llo").keys("dw").is("he|")`. Text
 * and cursors are written and compared as notation (`notation.testKit.ts`), so
 * a failure prints both buffers with their cursors.
 * - While the engine waits for a command line (`:`, `/`, `?`), the keys up to
 *   `<CR>` go to the command line's reducer (`cmdline.ts`), as the page's
 *   `<input>` and its special keys take them.
 * - A command that throws makes `keys` throw, after the engine has put itself
 *   back to normal mode (`engine.ts`).
 * - A command that waits (`ChangeContext.awaitResult`) is answered by a
 *   `FakePending` (`pending.testKit.ts`); its deadlines are `vim.clock`'s.
 */

import { errorMessage } from "./engineCore";
import { vimError } from "../../model/vimErrors";
import type { SettingValue } from "../../model/settingLayers";
import { HandClock } from "../../model/clock.testKit";
import { Refusal } from "../../model/refusal";
import type { SettingsOwner } from "./optionStore";
import type { GitLinesNow } from "./gitLines";
import { expect } from "vitest";
import { builtinRegistry } from "./builtins";
import type { Platform } from "../../model/keyNotation";
import type { OptionRef } from "./context";
import { Engine } from "./engine";
import type { Executor } from "./engineCore";
import { cmdlineEnv, createEngine } from "./createEngine";
import type {
  BoundCommands,
  DevHubLines,
  LanguagePorts,
  ExecutorServices,
} from "./services";
import { type Entry, Registry } from "./registry";
import type { EditorMode } from "../../model/keybindings";
import { parseKeys } from "./keys";
import {
  cmdlineKey,
  openCmdline,
  type CmdlineEnv,
  type CmdlineState,
} from "./cmdline";
import type { Keymap } from "./parser";
import { StringBuffer } from "./stringBuffer";
import {
  isVisual,
  type CursorSet,
  type Key,
  type Mode,
  type RegisterValue,
} from "./types";
import type { SessionHost } from "../session/host";
import { FakeView, type FakeViewOptions } from "./fakeView.testKit";
import { parse, print } from "./notation.testKit";

export interface VimOptions {
  /** The mode to start in: `visual` when the notation has a selection, else `normal`. */
  readonly mode?: Mode;
  readonly view?: FakeViewOptions;
  readonly entries?: readonly Entry[];
  /** Instead of the built-in one. */
  readonly registry?: Registry;
  /** What it holds to start with; `vim.clipboard` is it after. */
  readonly clipboard?: string;
  readonly fileName?: string;
  readonly session?: SessionHost;
  /**
   * The fakes of `languageFeatures.testKit.ts`; without them the engine has
   * none.
   */
  readonly language?: LanguagePorts;
  /** Of the buffer's text as it is. */
  readonly gitLines?: (lines: readonly string[]) => GitLinesNow;
  /** Set before the first key, by key (`{ "editor.indent_width": 2 }`). */
  readonly options?: Readonly<Record<string, SettingValue>>;
  /**
   * Of the test's own instead of the registry's: the engine loop alone
   * (`engine.test.ts`).
   */
  readonly keymap?: Keymap;
  readonly execute?: Executor;
  readonly readOnly?: boolean;
  /**
   * The person's `[[keybindings]]` in the Editor's modes;
   * `vim.keybindingProblems` is what `Registry.withBindings` refused.
   */
  readonly bindings?: readonly {
    readonly keys: string;
    readonly in: EditorMode;
    readonly command: string;
    readonly args?: readonly string[];
  }[];
  /** Keys main's layer takes first (`EditorKeybindings.taken`). */
  readonly taken?: readonly {
    readonly keys: string;
    readonly command: string;
  }[];
  /**
   * Default: the Mac, whose keys the tests are written in; a test of another
   * platform's keys names it.
   */
  readonly platform?: Platform;
  readonly commands?: BoundCommands;
  /** Default: one that has not answered yet. */
  readonly settings?: SettingsOwner;
  readonly commandHistory?: readonly string[];
  readonly devhub?: DevHubLines;
}

/** The one it runs in. */
const WINDOW = aWindow(1);

export class Vim {
  readonly buffer: StringBuffer;
  readonly view: FakeView;
  readonly engine: Engine;
  /** Unset with a keymap of the test's own. */
  readonly services: ExecutorServices | undefined;
  /** Set it to stand for another app's copy. */
  clipboard = "";
  readonly clock = Object.assign(new HandClock(), { waitAfterMs: 320 });
  /** While the engine waits for one. */
  private line: CmdlineState | undefined;
  /** What `Registry.withBindings` refused. */
  readonly keybindingProblems: readonly string[] = [];

  constructor(notation: string, options: VimOptions = {}) {
    const parsed = parse(notation);
    this.clipboard = options.clipboard ?? "";
    this.buffer = new StringBuffer(parsed.text);
    this.view = new FakeView(this.buffer, options.view);
    const mode = options.mode ?? (parsed.visual ? "visual" : "normal");
    if (options.keymap || options.execute) {
      if (!options.keymap || !options.execute) {
        throw new Error(
          "vim(…): a keymap of the test's own needs an executor too",
        );
      }
      this.engine = new Engine({
        buffer: this.buffer,
        view: this.view,
        keymap: options.keymap,
        execute: options.execute,
        cursors: parsed.cursors,
        mode,
        clock: this.clock,
      });
      return;
    }
    const registry = (
      options.registry ?? builtinRegistry(options.platform ?? "mac")
    ).with(options.entries ?? []);
    const person =
      options.bindings || options.taken
        ? registry.withBindings(
            (options.bindings ?? []).map((b, i) => ({
              keys: parseKeys(b.keys),
              place: b.in,
              command: b.command,
              args: b.args ?? [],
              source: { kind: "person" as const, row: i },
            })),
            (options.taken ?? []).map((t) => ({
              keys: parseKeys(t.keys),
              command: t.command,
              source: { kind: "default" },
            })),
          )
        : undefined;
    this.keybindingProblems = person?.problems ?? [];
    const made = createEngine({
      buffer: this.buffer,
      view: this.view,
      registry,
      keymap: person?.keymap,
      commands: options.commands,
      cursors: parsed.cursors,
      mode,
      windowId: WINDOW,
      clipboard: {
        read: () => this.clipboard,
        write: (text) => {
          this.clipboard = text;
        },
      },
      fileName: () => options.fileName,
      session: options.session,
      clock: this.clock,
      language: options.language,
      ...(options.gitLines === undefined
        ? {}
        : {
            gitLines: {
              changes: () =>
                options.gitLines!(this.buffer.getValue().split("\n")),
            },
          }),
      readOnly: options.readOnly,
      settings: options.settings ?? {
        setRun: () => new Promise(() => {}),
        persist: () =>
          Promise.reject(new Refusal("the test has no settings file")),
        answered: () => {},
      },
      ...(options.commandHistory === undefined
        ? {}
        : { commandHistory: () => options.commandHistory ?? [] }),
      devhub: options.devhub,
    });
    this.engine = made.engine;
    this.services = made.services;
    made.services.options.attach(this.buffer);
    for (const [name, value] of Object.entries(options.options ?? {})) {
      const entry = made.services.registry.option(name);
      if (entry === undefined) throw new Error(`vim(…): no setting ${name}`);
      // At the narrowest scope it admits, as `:set` sets it.
      const refused = made.services.options.set(
        name,
        value,
        entry.scopes[entry.scopes.length - 1],
        this.buffer,
        WINDOW,
      );
      if (refused !== undefined)
        throw new Error(`vim(…): ${name}=${String(value)}: ${refused}`);
    }
  }

  get mode(): Mode {
    return this.engine.mode;
  }

  get cursors(): CursorSet {
    return this.engine.cursors;
  }

  keys(keys: string): this {
    for (const key of parseKeys(keys)) this.press(key);
    return this;
  }

  commit(text: string): this {
    // Monaco types the commit itself while its input can be edited, before
    // the engine hears of it (`monaco/input.ts`).
    if (this.view.inputEditable) this.view.insert.type(text);
    this.engine.handleCommit(text);
    return this;
  }

  private press(key: Key): void {
    const kind = this.engine.awaitedLine;
    if (kind === undefined) {
      this.line = undefined;
      this.engine.handleKey(key);
      return;
    }
    const env: CmdlineEnv = this.services
      ? cmdlineEnv(this.services, this.buffer)
      : { history: () => [], register: () => undefined };
    const result = cmdlineKey(
      this.line ?? openCmdline(kind, this.engine.lineStart),
      key,
      env,
    );
    this.line = result.state;
    if (result.done === "submit") {
      this.line = undefined;
      this.engine.handleLine(result.state.text);
    } else if (result.done === "cancel") {
      this.line = undefined;
      this.engine.cancelLine();
    }
  }

  /** While the engine waits for one. */
  get cmdline(): CmdlineState | undefined {
    if (this.engine.awaitedLine === undefined) return undefined;
    return (
      this.line ?? openCmdline(this.engine.awaitedLine, this.engine.lineStart)
    );
  }

  is(notation: string): this {
    const expected = parse(notation);
    const visual = isVisual(this.mode);
    expect(this.notation()).toBe(
      print(expected.text, expected.cursors, { visual }),
    );
    return this;
  }

  option(name: string): SettingValue {
    if (!this.services)
      throw new Error("vim(…): no options with a keymap of the test's own");
    if (!this.services.options.has(name))
      throw new Error(`vim(…): no setting ${name}`);
    return this.services.options.get(name, this.buffer, WINDOW);
  }

  /** As a command reads one it names (`ctx.option`). */
  optionOf<T extends SettingValue>(ref: OptionRef<T>): T {
    return this.option(ref.key) as T;
  }

  /** `undefined`: empty. */
  register(name: string): RegisterValue | undefined {
    if (!this.services)
      throw new Error("vim(…): no registers with a keymap of the test's own");
    return this.services.registers.get(name);
  }

  isMode(mode: Mode): this {
    expect(this.mode).toBe(mode);
    return this;
  }

  notation(): string {
    return print(this.buffer.getValue(), this.cursors, {
      visual: isVisual(this.mode),
    });
  }
}

export function vim(notation: string, options?: VimOptions): Vim {
  return new Vim(notation, options);
}

/** What `v` tells on its engine's message, if anything. */
export const said = (v: Vim) => v.engine.message?.text;

/** Its keymap is the Mac's. */
export const registryOf = (entries: readonly Entry[]) =>
  new Registry(entries, "mac");

/** What a change in a buffer that takes none says. */
export const E21 = errorMessage(vimError.notModifiable());
