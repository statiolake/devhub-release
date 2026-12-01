/**
 * The values of the options the registry defines (`defineOption`): global
 * options once, buffer options per buffer, window options per window (by
 * the session's window id; 0 without a session), and the buffer's indent
 * options (`ts` `sw` `et`) read from and written to the `TextBuffer`
 * itself (`backing`). An information option (`info`: `ff`, `bomb`) is
 * read from the buffer, or from what the page provides (`provide`), and
 * never set. A bound option (`bind`: `'filetype'`, the model's language) is
 * read from and set through what the page binds it to.
 */

import type { TextBuffer } from "./buffer";
import type { OptionValue } from "./context";
import type { AnyOptionEntry, Registry } from "./registry";
import type { BufferId } from "./types";

export class OptionStore {
  private readonly global = new Map<string, OptionValue>();
  private readonly perBuffer = new Map<BufferId, Map<string, OptionValue>>();
  private readonly perWindow = new Map<number, Map<string, OptionValue>>();
  /** What the page says an information option is in a buffer (`provide`). */
  private readonly provided = new Map<
    string,
    (buffer: TextBuffer) => OptionValue | undefined
  >();
  /** What the page binds an option to (`bind`). */
  private readonly bound = new Map<string, OptionBinding>();
  /** `[editor.options]` (`startup`): what a buffer option is in a buffer that has not set it. */
  private readonly initial = new Map<string, OptionValue>();

  constructor(private readonly registry: Registry) {}

  private entry(name: string): AnyOptionEntry {
    const entry = this.registry.option(name);
    if (!entry) throw new Error(`options: no option ${JSON.stringify(name)}`);
    return entry;
  }

  /** An option's value in `buffer` and `window`; throws on a name no entry has. */
  get(name: string, buffer: TextBuffer, window = 0): OptionValue {
    const entry = this.entry(name);
    if (entry.backing) return buffer.getOptions()[entry.backing];
    const bound = this.bound.get(entry.name);
    if (bound) return bound.get(buffer);
    if (entry.info) {
      const info = entry.info as (b: TextBuffer) => OptionValue;
      return this.provided.get(entry.name)?.(buffer) ?? info(buffer);
    }
    const values =
      entry.scope === "buffer"
        ? this.perBuffer.get(buffer.id)
        : entry.scope === "window"
          ? this.perWindow.get(window)
          : this.global;
    return (
      values?.get(entry.name) ?? this.initial.get(entry.name) ?? entry.default
    );
  }

  /**
   * The startup values (`[editor.options]`, by name or short name): global
   * options are set at once, buffer options become what a buffer starts
   * with (`applyStartup` for the model's own indent options). Returns what
   * each refused value was refused for (Vim's E518 / E474 / E521), in order;
   * the others are applied.
   */
  startup(values: Readonly<Record<string, OptionValue>>): string[] {
    const refused: string[] = [];
    for (const [name, value] of Object.entries(values)) {
      const entry = this.registry.option(name);
      if (!entry) {
        refused.push(`E518: Unknown option: ${name}`);
        continue;
      }
      if (typeof value !== entry.type) {
        refused.push(
          `E474: Invalid argument: ${name}=${String(value)} (a ${entry.type} option)`,
        );
        continue;
      }
      const why = (
        entry.validate as ((v: OptionValue) => string | undefined) | undefined
      )?.(value);
      if (why !== undefined) {
        refused.push(why);
        continue;
      }
      if (entry.info) {
        refused.push(readOnlyOption(entry.name));
        continue;
      }
      if (this.bound.has(entry.name)) {
        refused.push(boundOption(entry.name));
        continue;
      }
      if (entry.scope === "global") this.global.set(entry.name, value);
      else this.initial.set(entry.name, value);
    }
    return refused;
  }

  /** Give a new buffer the startup values of its own indent options (`ts` `sw` `et`). */
  applyStartup(buffer: TextBuffer): void {
    const indent: Record<string, OptionValue> = {};
    for (const [name, value] of this.initial) {
      const backing = this.entry(name).backing;
      if (backing) indent[backing] = value;
    }
    if (Object.keys(indent).length > 0) buffer.updateOptions(indent);
  }

  /** What an information option is in a buffer, as the page knows it (`bomb`: the file's). */
  provide(
    name: string,
    value: (buffer: TextBuffer) => OptionValue | undefined,
  ): void {
    this.provided.set(this.entry(name).name, value);
  }

  /**
   * A buffer option whose value is the page's (`'filetype'`: the text
   * model's language): read through `binding.get`, set through
   * `binding.set` once the option's own checks pass, which may refuse it.
   */
  bind(name: string, binding: OptionBinding): void {
    const entry = this.entry(name);
    if (entry.scope !== "buffer" || entry.info || entry.backing) {
      throw new Error(`options: ${entry.name} cannot be bound`);
    }
    this.bound.set(entry.name, binding);
  }

  /** A new window's options are those of the window it was split from (Vim). */
  copyWindow(from: number, to: number): void {
    const values = this.perWindow.get(from);
    if (values) this.perWindow.set(to, new Map(values));
  }

  /** Whether `name` is an option. */
  has(name: string): boolean {
    return this.registry.option(name) !== undefined;
  }

  /**
   * Set an option. A value of the wrong type throws (a bug in the caller);
   * one the option refuses returns its reason and changes nothing.
   */
  set(
    name: string,
    value: OptionValue,
    buffer: TextBuffer,
    window = 0,
  ): string | undefined {
    const entry = this.entry(name);
    if (entry.info) return readOnlyOption(entry.name);
    if (typeof value !== entry.type) {
      throw new Error(
        `options: ${entry.name} is a ${entry.type}, not ${JSON.stringify(value)}`,
      );
    }
    const refused = (
      entry.validate as ((v: OptionValue) => string | undefined) | undefined
    )?.(value);
    if (refused !== undefined) return refused;
    if (entry.backing) {
      buffer.updateOptions({ [entry.backing]: value });
      return undefined;
    }
    const bound = this.bound.get(entry.name);
    if (bound) return bound.set(buffer, value);
    if (entry.scope === "buffer") {
      const values =
        this.perBuffer.get(buffer.id) ?? new Map<string, OptionValue>();
      values.set(entry.name, value);
      this.perBuffer.set(buffer.id, values);
    } else if (entry.scope === "window") {
      const values =
        this.perWindow.get(window) ?? new Map<string, OptionValue>();
      values.set(entry.name, value);
      this.perWindow.set(window, values);
    } else {
      this.global.set(entry.name, value);
    }
    return undefined;
  }
}

/** What a bound option is read from and set through (`OptionStore.bind`). */
export interface OptionBinding {
  get(buffer: TextBuffer): OptionValue;
  /** Set it, or why not (`E474: ...`). */
  set(buffer: TextBuffer, value: OptionValue): string | undefined;
}

/** Why a bound option is not a startup value. */
function boundOption(name: string): string {
  return `E: '${name}' is each file's own: set it with :set`;
}

/** Why an information option (`ff`, `bomb`) is not set. */
function readOnlyOption(name: string): string {
  return `E: '${name}' is shown here, not set: the file keeps its own`;
}
