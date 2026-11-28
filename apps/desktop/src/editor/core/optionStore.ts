/**
 * The values of the options the registry defines (`defineOption`): global
 * and window options once per engine, buffer options per buffer, and the
 * buffer's indent options (`ts` `sw` `et`) read from and written to the
 * `TextBuffer` itself (`backing`).
 */

import type { TextBuffer } from "./buffer";
import type { OptionValue } from "./context";
import type { AnyOptionEntry, Registry } from "./registry";
import type { BufferId } from "./types";

export class OptionStore {
  private readonly global = new Map<string, OptionValue>();
  private readonly perBuffer = new Map<BufferId, Map<string, OptionValue>>();
  /** `[editor.options]` (`startup`): what a buffer option is in a buffer that has not set it. */
  private readonly initial = new Map<string, OptionValue>();

  constructor(private readonly registry: Registry) {}

  private entry(name: string): AnyOptionEntry {
    const entry = this.registry.option(name);
    if (!entry) throw new Error(`options: no option ${JSON.stringify(name)}`);
    return entry;
  }

  /** An option's value in `buffer`; throws on a name no entry has. */
  get(name: string, buffer: TextBuffer): OptionValue {
    const entry = this.entry(name);
    if (entry.backing) return buffer.getOptions()[entry.backing];
    const values =
      entry.scope === "buffer" ? this.perBuffer.get(buffer.id) : this.global;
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
      if (entry.scope === "buffer") this.initial.set(entry.name, value);
      else this.global.set(entry.name, value);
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
  ): string | undefined {
    const entry = this.entry(name);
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
    if (entry.scope === "buffer") {
      const values =
        this.perBuffer.get(buffer.id) ?? new Map<string, OptionValue>();
      values.set(entry.name, value);
      this.perBuffer.set(buffer.id, values);
    } else {
      this.global.set(entry.name, value);
    }
    return undefined;
  }
}
