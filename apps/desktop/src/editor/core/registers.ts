/**
 * The registers (`docs/editor.md` "Registers"), Vim's set:
 *
 * - `"a`–`"z`, and `"A`–`"Z` appending to them (a linewise value, on either
 *   side, makes the result linewise: it starts on a new line);
 * - `"0`, the last yank made with no register named;
 * - `"1`–`"9`, deletes of a line or more (and of any size with the motions
 *   `% ( ) \` / ? n N { }`), shifting down; `"-`, the small deletes (within
 *   one line);
 * - `""`, the unnamed register: what was written last, whichever register
 *   it went to;
 * - `"_`, the black hole: it keeps nothing and reads as empty;
 * - `"+` and `"*`, the system clipboard (`Clipboard`, over a `ClipboardPort`);
 * - the read-only `".` (the last insert), `":` (the last ex line), `"/`
 *   (the last search pattern) and `"%` (the file name).
 *
 * A register holds **one value per cursor** and a type (`RegisterValue`).
 * A put spreads (`forPut`): when the value has as many values as there are
 * cursors, each cursor gets its own; otherwise every cursor gets the whole
 * register, its values joined as lines (VS Code's `multiCursorPaste:
 * spread`).
 */

import { linesOf } from "./buffer";
import type { RegisterValue } from "./types";

/** The system clipboard, as the page reaches it (`EditorBridge`). */
export interface ClipboardPort {
  /**
   * The clipboard's text now. The engine reads it while a key is handled, so
   * this is synchronous: the page keeps a copy fresh (read when the page
   * gets the focus, and after every write), and main's clipboard is the
   * truth (`docs/clipboard.md`).
   */
  read(): string;
  write(text: string): void;
}

/** Whether a command names a register, and not the unnamed one it goes to anyway. */
function isNamed(name: string | undefined): name is string {
  return name !== undefined && name !== '"';
}

/** A value as text: its values joined (`\n` between; a linewise value's lines each end in one). */
export function valueText(value: RegisterValue): string {
  if (value.type === "line") {
    return value.values
      .map((lines) => lines.map((l) => `${l}\n`).join(""))
      .join("");
  }
  return value.values.map((lines) => lines.join("\n")).join("\n");
}

/**
 * The system clipboard with DevHub's memory of what it wrote: text DevHub
 * wrote reads back as the value it came from, split per cursor and typed;
 * text from another app is one value, linewise when it ends in a line end
 * (Vim's rule for a foreign clipboard).
 */
export class Clipboard {
  private written: { text: string; value: RegisterValue } | undefined;

  constructor(private readonly port: ClipboardPort) {}

  write(value: RegisterValue): void {
    const text = valueText(value);
    this.port.write(text);
    this.written = { text, value };
  }

  /** The clipboard as a register value, or `undefined` when it is empty. */
  read(): RegisterValue | undefined {
    const text = this.port.read();
    if (this.written && this.written.text === text) return this.written.value;
    if (text === "") return undefined;
    const lines = linesOf(text);
    return lines.at(-1) === ""
      ? { type: "line", values: [lines.slice(0, -1)] }
      : { type: "char", values: [lines] };
  }
}

/** The read-only registers' sources. */
export interface RegisterSources {
  /** `".`: what the last insert typed. */
  lastInserted(): string | undefined;
  /** `"%`: the buffer's file name. */
  fileName(): string | undefined;
  /** `"/`: the last search pattern (`search.ts` `lastSearch`). */
  lastSearch(): string | undefined;
}

/** What a feature reaches the registers through (`ChangeContext.registers`). */
export interface Registers {
  /** Whether `name` names a register (`"$` does not: the command fails). */
  isValid(name: string): boolean;
  /** Whether a command may write `name`: not the registers DevHub fills (`".` `":` `"/` `"%`). */
  isWritable(name: string): boolean;
  /** Whether `name` holds text that may be run as keys or a command line (`@`, `:@`): not the clipboard, nor `"_`. */
  isRunnable(name: string): boolean;
  /** What `"x` holds; `undefined` when it is empty (and for `"_`). */
  get(name: string | undefined): RegisterValue | undefined;
  /** A yank into the command's register (`undefined`: `""` and `"0`). */
  yank(name: string | undefined, value: RegisterValue): void;
  /**
   * A delete into the command's register: with none named, `"1` (shifting
   * the numbered registers) for a delete of a line or more or when
   * `numbered` (the motions `% ( ) \` / ? n N { }`), otherwise `"-`.
   */
  delete(
    name: string | undefined,
    value: RegisterValue,
    options?: { readonly numbered?: boolean },
  ): void;
  /**
   * Write the system clipboard and nothing else (the GUI copy, `<D-c>`):
   * `""` and `"0` stay, and a put of the same text spreads again as `"+`'s.
   */
  toClipboard(value: RegisterValue): void;
  /** What each of `cursors` cursors puts (`forPut`). */
  forPut(value: RegisterValue, cursors: number): readonly RegisterValue[];
  /** Set the read-only register the engine fills after an ex line, `":`. (`"/` is the last search's, `RegisterSources`.) */
  setReadOnly(name: ":", text: string): void;
}

const APPEND = /^[A-Z]$/u;
const READ_ONLY = new Set([".", ":", "%", "/"]);
const CLIPBOARD = new Set(["*", "+"]);
/** Every register that holds text, in the order `:reg` lists them. An uppercase letter appends to its own, `"_` keeps nothing. */
export const REGISTERS: readonly string[] = [
  '"',
  ..."0123456789",
  ..."abcdefghijklmnopqrstuvwxyz",
  "-",
  ...CLIPBOARD,
  ...READ_ONLY,
];

/**
 * `value` with `more` appended (`"A`): value by value when both have as
 * many, as one value otherwise; linewise if either is.
 */
function append(value: RegisterValue, more: RegisterValue): RegisterValue {
  const linewise = value.type === "line" || more.type === "line";
  const pairs =
    value.values.length === more.values.length
      ? value.values.map((lines, i) => [lines, more.values[i]] as const)
      : [[value.values.flat(), more.values.flat()] as const];
  return {
    type: linewise ? "line" : value.type === "block" ? "block" : "char",
    values: pairs.map(([a, b]) =>
      linewise
        ? [...a, ...b]
        : [...a.slice(0, -1), (a.at(-1) ?? "") + (b[0] ?? ""), ...b.slice(1)],
    ),
  };
}

/** One value of `lines` (Vim's form of `text`). */
export function textValue(text: string): RegisterValue {
  return { type: "char", values: [text.split("\n")] };
}

export class RegisterStore implements Registers {
  private readonly values = new Map<string, RegisterValue>();
  private unnamed: RegisterValue | undefined;
  private readonly readOnly = new Map<string, string>();
  private readonly clipboard: Clipboard | undefined;

  constructor(
    port: ClipboardPort | undefined,
    private readonly sources: RegisterSources,
  ) {
    this.clipboard = port && new Clipboard(port);
  }

  isValid(name: string): boolean {
    return name === "_" || APPEND.test(name) || REGISTERS.includes(name);
  }

  isWritable(name: string): boolean {
    return this.isValid(name) && !READ_ONLY.has(name);
  }

  isRunnable(name: string): boolean {
    return this.isValid(name) && name !== "_" && !CLIPBOARD.has(name);
  }

  private check(name: string): void {
    if (!this.isValid(name))
      throw new Error(`registers: "${name} is no register`);
  }

  get(name: string | undefined): RegisterValue | undefined {
    if (name === undefined || name === '"') return this.unnamed;
    this.check(name);
    if (name === "_") return undefined;
    if (CLIPBOARD.has(name)) return this.clipboardOrThrow().read();
    if (name === ".") return this.text(this.sources.lastInserted());
    if (name === "%") return this.text(this.sources.fileName());
    if (name === "/") return this.text(this.sources.lastSearch());
    if (name === ":") return this.text(this.readOnly.get(name));
    return this.values.get(name.toLowerCase());
  }

  private text(text: string | undefined): RegisterValue | undefined {
    return text === undefined || text === "" ? undefined : textValue(text);
  }

  private clipboardOrThrow(): Clipboard {
    if (!this.clipboard)
      throw new Error("registers: no clipboard port was given");
    return this.clipboard;
  }

  /** Write `value` to a named or special register; `""` follows. False for `"_`. */
  private write(name: string, value: RegisterValue): void {
    this.check(name);
    if (READ_ONLY.has(name)) {
      throw new Error(`registers: "${name} is read-only`);
    }
    if (name === "_") return;
    if (CLIPBOARD.has(name)) {
      this.clipboardOrThrow().write(value);
      this.unnamed = value;
      return;
    }
    const key = name.toLowerCase();
    const old = this.values.get(key);
    const next = APPEND.test(name) && old ? append(old, value) : value;
    this.values.set(key, next);
    this.unnamed = next;
  }

  yank(name: string | undefined, value: RegisterValue): void {
    if (isNamed(name)) return this.write(name, value);
    this.values.set("0", value);
    this.unnamed = value;
  }

  delete(
    name: string | undefined,
    value: RegisterValue,
    options: { readonly numbered?: boolean } = {},
  ): void {
    if (isNamed(name)) return this.write(name, value);
    const small =
      value.type !== "line" &&
      value.values.every((lines) => lines.length === 1);
    if (small && !options.numbered) {
      this.values.set("-", value);
    } else {
      for (let n = 9; n > 1; n--) {
        const below = this.values.get(String(n - 1));
        if (below) this.values.set(String(n), below);
        else this.values.delete(String(n));
      }
      this.values.set("1", value);
      if (small) this.values.set("-", value);
    }
    this.unnamed = value;
  }

  toClipboard(value: RegisterValue): void {
    this.clipboardOrThrow().write(value);
  }

  forPut(value: RegisterValue, cursors: number): readonly RegisterValue[] {
    if (value.values.length === cursors) {
      return value.values.map((lines) => ({
        type: value.type,
        values: [lines],
      }));
    }
    const whole: RegisterValue = {
      type: value.type,
      values: [value.values.flat()],
    };
    return Array.from({ length: cursors }, () => whole);
  }

  setReadOnly(name: ":", text: string): void {
    this.readOnly.set(name, text);
  }
}
