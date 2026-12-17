/**
 * The values of the settings (`model/editorSettings.ts`, one option entry
 * each, `defineOption`; and each enabled extension's, `declare`), by the
 * one resolver: the narrowest scope the setting admits that holds a value
 * (the buffer's, the window's, the buffer's language's, the global one),
 * and in the two scopes a file holds (the language's, the global) this
 * run's value over the file's (main's layers, given to every page:
 * `setLayers`), then the declared default.
 *
 * - A buffer's indent settings (`backing`: `editor.tab_width` …) live in
 *   the `TextBuffer`'s own options too: each buffer the store is told of
 *   (`attach`) is given the value in effect, again whenever a layer under
 *   its own changes, and when its language changes (`attach` again).
 * - A fact of the buffer (`info`: `editor.line_ending`, `editor.bom`) is
 *   read from the buffer, or from what the page provides (`provide`), and
 *   never set. A bound setting (`bind`: `editor.language`, the model's
 *   language; `editor.end_of_line`, the file's) is read from and set
 *   through what the page binds it to.
 * - An extension's settings are declarations like DevHub's
 *   (`SettingDeclaration`, keyed `<name>.<setting>`), with no part of the
 *   Editor's own: main tells them with the layers.
 */

import type { TextBuffer } from "./buffer";
import type { OptionValue } from "./context";
import type { AnyOptionEntry, Registry } from "./registry";
import type { BufferId } from "./types";
import { checkValue } from "../../model/schema";
import { settingFile, type SettingSource } from "../../model/settingCommands";
import type {
  FileValues,
  SettingDeclaration,
  SettingScope,
} from "../../model/settingLayers";

/** The two layers main keeps, each global and per language: the file's values and the run-time ones. */
export interface GlobalLayers {
  readonly file: FileValues;
  readonly run: FileValues;
  /** The extensions' settings, declared as DevHub's are (absent: as they were). */
  readonly declarations?: readonly SettingDeclaration[];
}

/** A value in effect, where it comes from, and the language it was looked up by. */
export interface Resolved {
  readonly value: OptionValue;
  readonly source: SettingSource;
  /** The buffer's language, for a language source. */
  readonly language?: string;
}

/** A setting as the store reads it: an option entry, or an extension's declaration. */
export interface Setting {
  readonly name: string;
  readonly default: OptionValue;
  readonly schema: AnyOptionEntry["schema"];
  readonly scopes: readonly SettingScope[];
  readonly description: string;
  readonly info?: AnyOptionEntry["info"];
  readonly backing?: AnyOptionEntry["backing"];
  readonly validate?: AnyOptionEntry["validate"];
}

/** Values by setting key, and per language. */
interface Layer {
  readonly global: Map<string, OptionValue>;
  readonly languages: Map<string, Map<string, OptionValue>>;
}

const newLayer = (): Layer => ({ global: new Map(), languages: new Map() });

export class OptionStore {
  private readonly file = newLayer();
  private readonly run = newLayer();
  private readonly perBuffer = new Map<BufferId, Map<string, OptionValue>>();
  private readonly perWindow = new Map<number, Map<string, OptionValue>>();
  /** The extensions' settings (`declare`), by key. */
  private readonly declared = new Map<string, Setting>();
  /** Buffer and window values kept for a setting not declared yet (an extension's, before main told it). */
  private pending: LocalValues | undefined;
  /** The buffers whose own indent options follow the layers (`attach`). */
  private readonly buffers = new Map<BufferId, TextBuffer>();
  /** The indent options each attached buffer was last given (`sync`). */
  private readonly synced = new Map<BufferId, Record<string, OptionValue>>();
  /** What the page says a fact is in a buffer (`provide`). */
  private readonly provided = new Map<
    string,
    (buffer: TextBuffer) => OptionValue | undefined
  >();
  /** What the page binds a setting to (`bind`). */
  private readonly bound = new Map<string, OptionBinding>();

  constructor(private readonly registry: Registry) {}

  /** A setting by key: DevHub's option entry, or an extension's declaration. */
  find(name: string): Setting | undefined {
    return this.registry.option(name) ?? this.declared.get(name);
  }

  /** Every setting: DevHub's in definition order, then the extensions'. */
  list(): readonly Setting[] {
    return [...this.registry.options(), ...this.declared.values()];
  }

  private entry(name: string): Setting {
    const entry = this.find(name);
    if (!entry) throw new Error(`options: no setting ${JSON.stringify(name)}`);
    return entry;
  }

  private local(
    entry: Setting,
    scope: "buffer" | "window",
    buffer: TextBuffer,
    window: number,
  ): Map<string, OptionValue> | undefined {
    if (!entry.scopes.includes(scope)) return undefined;
    return scope === "buffer"
      ? this.perBuffer.get(buffer.id)
      : this.perWindow.get(window);
  }

  /** The buffer's language (`editor.language`), which its language-scope values are looked up by. */
  languageOf(buffer: TextBuffer): string {
    if (!this.find("editor.language")) return "plaintext";
    return String(this.resolve("editor.language", buffer).value);
  }

  /** The value in effect and where it comes from. */
  resolve(name: string, buffer: TextBuffer, window = 0): Resolved {
    const entry = this.entry(name);
    const bound = this.bound.get(entry.name);
    if (bound) return { value: bound.get(buffer), source: "buffer" };
    if (entry.info) {
      const info = entry.info as (b: TextBuffer) => OptionValue;
      return {
        value: this.provided.get(entry.name)?.(buffer) ?? info(buffer),
        source: "buffer",
      };
    }
    for (const scope of ["buffer", "window"] as const) {
      const value = this.local(entry, scope, buffer, window)?.get(entry.name);
      if (value !== undefined) return { value, source: scope };
    }
    if (entry.scopes.includes("language")) {
      const language = this.languageOf(buffer);
      const run = this.run.languages.get(language)?.get(entry.name);
      if (run !== undefined)
        return { value: run, source: "language-run", language };
      const file = this.file.languages.get(language)?.get(entry.name);
      if (file !== undefined)
        return { value: file, source: "language-file", language };
    }
    return this.globalValue(entry);
  }

  /** `resolve` in an attached buffer, by its id; `undefined` when none is attached. */
  resolveIn(name: string, id: BufferId, window = 0): Resolved | undefined {
    const buffer = this.buffers.get(id);
    return buffer === undefined
      ? undefined
      : this.resolve(name, buffer, window);
  }

  /** `set` in an attached buffer, by its id: why not when none is attached. */
  setIn(
    name: string,
    value: OptionValue | undefined,
    scope: SettingScope,
    id: BufferId,
  ): string | undefined {
    const buffer = this.buffers.get(id);
    if (buffer === undefined) return "its buffer is not loaded";
    return this.set(name, value, scope, buffer);
  }

  /** The extensions' settings (`declare`). */
  extensionSettings(): readonly Setting[] {
    return [...this.declared.values()];
  }

  private globalValue(entry: Setting): Resolved {
    const run = this.run.global.get(entry.name);
    if (run !== undefined) return { value: run, source: "run" };
    const file = this.file.global.get(entry.name);
    if (file !== undefined) return { value: file, source: "file" };
    return { value: entry.default, source: "default" };
  }

  /** A setting's value in `buffer` and `window`; throws on a key no setting has. */
  get(name: string, buffer: TextBuffer, window = 0): OptionValue {
    return this.resolve(name, buffer, window).value;
  }

  /** A setting's global value, which needs no buffer: one that admits no narrower scope. */
  getGlobal(name: string): OptionValue {
    const entry = this.entry(name);
    if (
      entry.scopes.some((s) => s !== "global") ||
      entry.info !== undefined ||
      this.bound.has(entry.name)
    )
      throw new Error(`options: ${entry.name} is not global only`);
    return this.globalValue(entry).value;
  }

  /**
   * The layers from main: the extensions' declarations first, then each
   * value checked against its setting (a key no setting has, or a value it
   * refuses, is returned as said; so is a scope it does not admit); the
   * others replace the layers whole, and every attached buffer follows.
   * Buffer and window values kept for a setting not declared before are
   * taken now, or said.
   */
  setLayers(layers: GlobalLayers): string[] {
    const refused: string[] = [];
    if (layers.declarations !== undefined) this.declare(layers.declarations);
    // Said as the file or the command that set it (`settings.toml`,
    // `:setglobal`; a language's with it: `settings.toml (go)`).
    const fill = (into: Layer, values: FileValues, file: boolean) => {
      into.global.clear();
      into.languages.clear();
      for (const [name, value] of Object.entries(values.global)) {
        const why = this.refusal(name, value, "global");
        const where = file ? settingFile(name) : ":setglobal";
        if (why !== undefined) refused.push(`${where}: ${why}`);
        else into.global.set(name, value);
      }
      for (const [language, byKey] of Object.entries(values.languages))
        for (const [name, value] of Object.entries(byKey)) {
          const why = this.refusal(name, value, "language");
          const where = file
            ? `${settingFile(name)} (${language})`
            : `:setlanguage (${language})`;
          if (why !== undefined) refused.push(`${where}: ${why}`);
          else this.mapOf(into.languages, language).set(name, value);
        }
    };
    fill(this.file, layers.file, true);
    fill(this.run, layers.run, false);
    const pending = this.pending;
    this.pending = undefined;
    if (pending !== undefined) refused.push(...this.restoreLocals(pending));
    for (const buffer of this.buffers.values()) this.sync(buffer);
    return refused;
  }

  /**
   * The extensions' settings now (each enabled extension's manifest), in
   * place of those declared before; a key DevHub's own settings have is
   * refused (a manifest's is `<name>.<setting>`, and no extension is named
   * `editor`). A value held for a setting no longer declared stays with
   * its buffer or window, unread, as one of a key never declared does.
   */
  declare(declarations: readonly SettingDeclaration[]): void {
    this.declared.clear();
    for (const one of declarations) {
      if (this.registry.option(one.key))
        throw new Error(`options: ${one.key} is DevHub's own setting`);
      this.declared.set(one.key, {
        name: one.key,
        default: one.default,
        schema: one.schema,
        scopes: one.scopes,
        description: one.description,
      });
    }
  }

  /** Why `value` cannot be the setting's at `scope`, or `undefined`. */
  refusal(
    name: string,
    value: unknown,
    scope: SettingScope,
  ): string | undefined {
    const entry = this.find(name);
    if (!entry) return `${name} という設定はありません`;
    if (!entry.scopes.includes(scope))
      return scopeRefusal(name, scope, entry.scopes);
    if (entry.info) return readOnly(entry.name);
    const checked = checkValue(entry.schema, value);
    if ("error" in checked) return `${name}: ${checked.error}`;
    return (
      entry.validate as ((v: OptionValue) => string | undefined) | undefined
    )?.(value as OptionValue);
  }

  /**
   * Tell the store of a buffer, or of its new language: its indent options
   * become the values in effect. Told of the new language of a buffer it
   * knows, it gives only the options whose value in effect changed with
   * it, so a language with no values of its own leaves the buffer's as
   * they are (an indent found in the text, say).
   */
  attach(buffer: TextBuffer): void {
    const known = this.buffers.get(buffer.id) === buffer;
    this.buffers.set(buffer.id, buffer);
    this.sync(buffer, known);
  }

  /**
   * The buffer's text is gone (its model disposed): it is told of nothing
   * more. Its own values stay, by its number, for a model made for it again.
   */
  detach(buffer: TextBuffer): void {
    if (this.buffers.get(buffer.id) === buffer) {
      this.buffers.delete(buffer.id);
      this.synced.delete(buffer.id);
    }
  }

  /**
   * The buffer's own indent options, as the resolver has them; `changed`:
   * only those whose value differs from what the buffer was last given.
   */
  private sync(buffer: TextBuffer, changed = false): void {
    const indent: Record<string, OptionValue> = {};
    for (const entry of this.registry.options())
      if (entry.backing)
        indent[entry.backing] = this.resolve(entry.name, buffer).value;
    const last = this.synced.get(buffer.id);
    this.synced.set(buffer.id, indent);
    const given = changed
      ? Object.fromEntries(
          Object.entries(indent).filter(
            ([key, value]) => last?.[key] !== value,
          ),
        )
      : indent;
    if (Object.keys(given).length > 0) buffer.updateOptions(given);
  }

  /** What a fact is in a buffer, as the page knows it (`editor.bom`: the file's). */
  provide(
    name: string,
    value: (buffer: TextBuffer) => OptionValue | undefined,
  ): void {
    this.provided.set(this.entry(name).name, value);
  }

  /**
   * A buffer setting whose value is the page's (`editor.language`: the
   * text model's language): read through `binding.get`, set through
   * `binding.set` once the setting's own checks pass, which may refuse it.
   */
  bind(name: string, binding: OptionBinding): void {
    const entry = this.entry(name);
    if (
      entry.scopes.length !== 1 ||
      entry.scopes[0] !== "buffer" ||
      entry.info ||
      entry.backing
    ) {
      throw new Error(`options: ${entry.name} cannot be bound`);
    }
    this.bound.set(entry.name, binding);
  }

  /** A new window's values are those of the window it was split from (Vim). */
  copyWindow(from: number, to: number): void {
    const values = this.perWindow.get(from);
    if (values) this.perWindow.set(to, new Map(values));
  }

  /** Whether `name` is a setting. */
  has(name: string): boolean {
    return this.find(name) !== undefined;
  }

  /**
   * Set a setting at a scope it admits, or drop the value there
   * (`undefined`): why not, or `undefined` once done. The global and the
   * language scope here are the run-time layer (the page's copy of
   * main's: main is told by the caller, `:setglobal`, `:setlanguage`); the
   * language is the buffer's.
   */
  set(
    name: string,
    value: OptionValue | undefined,
    scope: SettingScope,
    buffer: TextBuffer,
    window = 0,
  ): string | undefined {
    const entry = this.entry(name);
    if (value !== undefined) {
      const why = this.refusal(name, value, scope);
      if (why !== undefined) return why;
    } else if (!entry.scopes.includes(scope)) {
      return scopeRefusal(name, scope, entry.scopes);
    }
    const bound = this.bound.get(entry.name);
    if (bound) {
      if (value === undefined)
        return `${name} はバッファ自身の値のため、外せる値はありません`;
      const why = bound.set(buffer, value);
      // A new language: the values looked up by it.
      if (why === undefined) this.sync(buffer, true);
      return why;
    }
    const values =
      scope === "buffer"
        ? this.mapOf(this.perBuffer, buffer.id)
        : scope === "window"
          ? this.mapOf(this.perWindow, window)
          : scope === "language"
            ? this.mapOf(this.run.languages, this.languageOf(buffer))
            : this.run.global;
    if (value === undefined) values.delete(entry.name);
    else values.set(entry.name, value);
    // A buffer's language is what its language values are looked up by.
    if (entry.backing || entry.name === "editor.language") {
      const changed = !entry.backing;
      if (scope === "buffer") this.sync(buffer, changed);
      else for (const one of this.buffers.values()) this.sync(one, changed);
    }
    return undefined;
  }

  private mapOf<K>(
    maps: Map<K, Map<string, OptionValue>>,
    key: K,
  ): Map<string, OptionValue> {
    let values = maps.get(key);
    if (!values) {
      values = new Map<string, OptionValue>();
      maps.set(key, values);
    }
    return values;
  }

  /** The values set at a buffer's and a window's scope, to keep them over a page made anew. */
  locals(): LocalValues {
    const out = (maps: Map<number, Map<string, OptionValue>>) =>
      [...maps].flatMap(([id, values]) =>
        values.size === 0 ? [] : [{ id, values: Object.fromEntries(values) }],
      );
    return { buffers: out(this.perBuffer), windows: out(this.perWindow) };
  }

  /**
   * The values `locals` gave, back (each checked again: a refused one is
   * said). One of a setting not known yet (an extension's, declared when
   * main's layers come: `setLayers`) is kept until then; `wait`: the
   * layers have not come yet.
   */
  restoreLocals(locals: LocalValues, wait = false): string[] {
    const refused: string[] = [];
    const later: {
      buffers: LocalValues["buffers"][number][];
      windows: LocalValues["windows"][number][];
    } = { buffers: [], windows: [] };
    const fill = (
      maps: Map<number, Map<string, OptionValue>>,
      kept: LocalValues["buffers"],
      scope: "buffer" | "window",
    ) => {
      for (const { id, values } of kept)
        for (const [name, value] of Object.entries(values)) {
          if (wait && !this.has(name)) {
            later[scope === "buffer" ? "buffers" : "windows"].push({
              id,
              values: { [name]: value },
            });
            continue;
          }
          const why = this.refusal(name, value, scope);
          if (why !== undefined) refused.push(why);
          else this.mapOf(maps, id).set(name, value);
        }
    };
    fill(this.perBuffer, locals.buffers, "buffer");
    fill(this.perWindow, locals.windows, "window");
    if (later.buffers.length > 0 || later.windows.length > 0)
      this.pending = later;
    for (const buffer of this.buffers.values()) this.sync(buffer);
    return refused;
  }
}

/** A buffer's and a window's own values, by id (`OptionStore.locals`). */
export interface LocalValues {
  readonly buffers: readonly {
    readonly id: number;
    readonly values: Readonly<Record<string, OptionValue>>;
  }[];
  readonly windows: readonly {
    readonly id: number;
    readonly values: Readonly<Record<string, OptionValue>>;
  }[];
}

/** What a bound setting is read from and set through (`OptionStore.bind`). */
export interface OptionBinding {
  get(buffer: TextBuffer): OptionValue;
  /** Set it, or why not. */
  set(buffer: TextBuffer, value: OptionValue): string | undefined;
}

/** Why a fact of the buffer (`editor.line_ending`, `editor.bom`) is not set. */
function readOnly(name: string): string {
  return `${name} はファイルから読んだままの値で、表示するだけです。設定はできません`;
}

/** A setting asked for at a scope it does not admit (`buffer`, `global`, …: the scopes' names). */
export function scopeRefusal(
  name: string,
  scope: string,
  scopes: readonly string[],
): string {
  return `${name} は ${scope} の範囲に値を持ちません（持てる範囲: ${scopes.join(", ")}）`;
}
