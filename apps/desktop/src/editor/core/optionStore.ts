/**
 * The values of the settings (`model/editorSettings.ts`, one option entry
 * each, `defineOption`; and each enabled extension's, `declare`), by the
 * one resolver: the narrowest scope the setting admits that holds a value
 * (the buffer's, the window's, the buffer's language's, the global one),
 * and in the two scopes a file holds (the language's, the global) this
 * run's value over the file's (main's layers, given to every page:
 * `setLayers`), then the declared default.
 *
 * What is set for this run is main's: `set` at the global or the language
 * scope asks main (`SettingsOwner.setRun`) and keeps what was asked over
 * main's layers only while it is on its way, so it is in effect at once. It
 * goes once the layers that have it have come, or with main's refusal,
 * which is said.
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

import type { WindowId } from "../../model/editorIds";
import type {
  SettingValue,
  GlobalLayers,
  LocalValues,
  LocalScope,
  FileScope,
} from "../../model/settingLayers";
import type { TextBuffer } from "./buffer";
import type { AnyOptionEntry, Registry } from "./registry";
import type { BufferId } from "./types";
import { failureText } from "../../model/failure";
import { Refusal } from "../../model/refusal";
import { settingFile, type SettingInEffect } from "../../model/settingCommands";
import {
  heldAt,
  settingRefusal,
  type LayerValues,
  type SettingDeclaration,
  type SettingScope,
  NO_VALUES,
} from "../../model/settingLayers";

export const noSetting = (name: string) =>
  new Error(`options: no setting ${JSON.stringify(name)}`);

/** Main, whose the global layers of the settings are, as a page's store asks it. */
export interface SettingsOwner {
  /**
   * Set a value for this run (`undefined`: drop it), global or (`language`)
   * that language's, for every page: the layers' `runRevision` that has it;
   * rejects with why not.
   */
  setRun(
    name: string,
    value: SettingValue | undefined,
    language?: string,
  ): Promise<number>;
  /** Write a value to the setting's file, as the Settings window does. */
  persist(
    name: string,
    value: SettingValue | undefined,
    language?: string,
  ): Promise<void>;
  /**
   * What `setRun` was asked has been answered, so the values in effect may
   * be others than were shown; `refused`: it was taken back, and why.
   */
  answered(refused?: string): void;
}

/** A value for this run on its way to main. */
interface Asked {
  readonly name: string;
  readonly value: SettingValue | undefined;
  readonly language: string | undefined;
  /** The `runRevision` that has it, once main has said yes. */
  revision?: number;
}

/** A value in effect, where it comes from, and the language it was looked up by. */
export interface ResolvedOption extends Omit<SettingInEffect, "value"> {
  readonly value: SettingValue;
}

/** A setting as the store reads it: an option entry, or an extension's declaration. */
export type StoreSetting = SettingDeclaration &
  Partial<Pick<AnyOptionEntry, "info" | "backing">>;

export class OptionStore {
  /** Main's layers as last told, without what the page's settings refuse. */
  private file = NO_VALUES;
  private run = NO_VALUES;
  private runRevision = 0;
  /** Set here for this run and not in main's layers yet, oldest first. */
  private asked: readonly Asked[] = [];
  private readonly perBuffer = new Map<BufferId, Map<string, SettingValue>>();
  private readonly perWindow = new Map<number, Map<string, SettingValue>>();
  /** The extensions' settings (`declare`), by key. */
  private readonly declared = new Map<string, StoreSetting>();
  /** Buffer and window values kept for a setting not declared yet (an extension's, before main told it). */
  private pending: LocalValues | undefined;
  /** The buffers whose own indent options follow the layers (`attach`). */
  private readonly buffers = new Map<BufferId, TextBuffer>();
  /** The indent options each attached buffer was last given (`sync`). */
  private readonly synced = new Map<BufferId, Record<string, SettingValue>>();
  /** What the page says a fact is in a buffer (`provide`). */
  private readonly provided = new Map<
    string,
    (buffer: TextBuffer) => SettingValue | undefined
  >();
  /** What the page binds a setting to (`bind`). */
  private readonly bound = new Map<string, OptionBinding>();

  constructor(
    private readonly registry: Registry,
    private readonly owner?: SettingsOwner,
  ) {}

  /** A setting by key: DevHub's option entry, or an extension's declaration. */
  find(name: string): StoreSetting | undefined {
    return this.registry.option(name) ?? this.declared.get(name);
  }

  /** Every setting: DevHub's in the order they are declared, then the extensions'. */
  list(): readonly StoreSetting[] {
    return [...this.registry.options(), ...this.declared.values()];
  }

  private entry(name: string): StoreSetting {
    const entry = this.find(name);
    if (!entry) throw noSetting(name);
    return entry;
  }

  private local(
    entry: StoreSetting,
    scope: LocalScope,
    buffer: TextBuffer,
    window: WindowId,
  ): Map<string, SettingValue> | undefined {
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
  resolve(name: string, buffer: TextBuffer, window = 0): ResolvedOption {
    const entry = this.entry(name);
    const bound = this.bound.get(entry.key);
    if (bound) return { value: bound.get(buffer), source: "buffer" };
    if (entry.info) {
      const info = entry.info as (b: TextBuffer) => SettingValue;
      return {
        value: this.provided.get(entry.key)?.(buffer) ?? info(buffer),
        source: "buffer",
      };
    }
    for (const scope of ["buffer", "window"] as const) {
      const value = this.local(entry, scope, buffer, window)?.get(entry.key);
      if (value !== undefined) return { value, source: scope };
    }
    if (entry.scopes.includes("language")) {
      const language = this.languageOf(buffer);
      const held = this.held(entry.key, language);
      if (held !== undefined)
        return { value: held.value, source: `language-${held.from}`, language };
    }
    return this.globalValue(entry);
  }

  /** `resolve` in an attached buffer, by its id; `undefined` when none is attached. */
  resolveIn(
    name: string,
    id: BufferId,
    window = 0,
  ): ResolvedOption | undefined {
    const buffer = this.buffers.get(id);
    return buffer === undefined
      ? undefined
      : this.resolve(name, buffer, window);
  }

  /** `set` in an attached buffer, by its id: why not when none is attached. */
  setIn(
    name: string,
    value: SettingValue | undefined,
    scope: SettingScope,
    id: BufferId,
  ): string | undefined {
    const buffer = this.buffers.get(id);
    if (buffer === undefined)
      return "バッファの中身を読み込んでいないため、設定できません";
    return this.set(name, value, scope, buffer);
  }

  /** The extensions' settings (`declare`). */
  extensionSettings(): readonly StoreSetting[] {
    return [...this.declared.values()];
  }

  /** The value at a scope main keeps, by what is on its way there and its layers. */
  private held(name: string, language?: string): ReturnType<typeof heldAt> {
    const asked = this.asked
      .filter((one) => one.name === name && one.language === language)
      .at(-1);
    if (asked?.value !== undefined) return { value: asked.value, from: "run" };
    const { file } = this;
    const run = asked === undefined ? this.run : NO_VALUES;
    return heldAt({ run, file }, name, language);
  }

  private globalValue(entry: StoreSetting): ResolvedOption {
    const held = this.held(entry.key);
    if (held !== undefined) return { value: held.value, source: held.from };
    return { value: entry.default, source: "default" };
  }

  /** A setting's value in `buffer` and `window`; throws on a key no setting has. */
  get(name: string, buffer: TextBuffer, window = 0): SettingValue {
    return this.resolve(name, buffer, window).value;
  }

  /** A setting's global value, which needs no buffer: one that admits no narrower scope. */
  getGlobal(name: string): SettingValue {
    const entry = this.entry(name);
    if (
      entry.scopes.some((s) => s !== "global") ||
      entry.info !== undefined ||
      this.bound.has(entry.key)
    )
      throw new Error(`options: ${entry.key} is not global only`);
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
    const taken = (values: LayerValues, file: boolean): LayerValues => {
      const accepted = (
        byKey: Readonly<Record<string, SettingValue>>,
        scope: SettingScope,
        where: (name: string) => string,
      ) =>
        Object.fromEntries(
          Object.entries(byKey).filter(([name, value]) => {
            const why = this.refusal(name, value, scope);
            if (why !== undefined) refused.push(`${where(name)}: ${why}`);
            return why === undefined;
          }),
        );
      return {
        global: accepted(values.global, "global", (name) =>
          file ? settingFile(name) : ":setglobal",
        ),
        languages: Object.fromEntries(
          Object.entries(values.languages).map(([language, byKey]) => [
            language,
            accepted(byKey, "language", (name) =>
              file
                ? `${settingFile(name)} (${language})`
                : `:setlanguage (${language})`,
            ),
          ]),
        ),
      };
    };
    this.file = taken(layers.file, true);
    this.run = taken(layers.run, false);
    this.runRevision = layers.runRevision;
    this.dropArrived();
    const pending = this.pending;
    this.pending = undefined;
    if (pending !== undefined) refused.push(...this.restoreLocals(pending));
    for (const buffer of this.buffers.values()) this.sync(buffer);
    return refused;
  }

  /** What was on its way and is in main's layers by now is theirs. */
  private dropArrived(): void {
    this.asked = this.asked.filter(
      ({ revision }) => revision === undefined || revision > this.runRevision,
    );
  }

  /**
   * Ask main for a value of this run, in effect here from now. Main's answer
   * and its layers come in either order.
   */
  private ask(
    owner: SettingsOwner,
    name: string,
    value: SettingValue | undefined,
    language: string | undefined,
  ): void {
    const asked: Asked = { name, value, language };
    this.asked = [...this.asked, asked];
    const settled = (refused?: string) => {
      for (const buffer of this.buffers.values()) this.sync(buffer, true);
      owner.answered(refused);
    };
    owner.setRun(name, value, language).then(
      (revision) => {
        asked.revision = revision;
        this.dropArrived();
        settled();
      },
      (failure: unknown) => {
        this.asked = this.asked.filter((one) => one !== asked);
        settled(failureText(failure));
      },
    );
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
      this.declared.set(one.key, one);
    }
  }

  /** Why `value` cannot be the setting's at `scope`, or `undefined`. */
  refusal(
    name: string,
    value: unknown,
    scope: SettingScope,
  ): string | undefined {
    const entry = this.find(name);
    if (entry?.info && value !== undefined && entry.scopes.includes(scope))
      return readOnly(entry.key);
    return settingRefusal(name, entry, value, scope);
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
    const indent: Record<string, SettingValue> = {};
    for (const entry of this.registry.options())
      if (entry.backing)
        indent[entry.backing] = this.resolve(entry.key, buffer).value;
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
    value: (buffer: TextBuffer) => SettingValue | undefined,
  ): void {
    this.provided.set(this.entry(name).key, value);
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
      throw new Error(`options: ${entry.key} cannot be bound`);
    }
    this.bound.set(entry.key, binding);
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
   * (`undefined`): why not, or `undefined` once done. A value at the global
   * or the language scope is this run's, which main is asked for (`ask`);
   * the language is the buffer's.
   */
  set(
    name: string,
    value: SettingValue | undefined,
    scope: SettingScope,
    buffer: TextBuffer,
    window = 0,
  ): string | undefined {
    const entry = this.entry(name);
    const why = this.refusal(name, value, scope);
    if (why !== undefined) return why;
    const bound = this.bound.get(entry.key);
    if (bound) {
      if (value === undefined)
        return `${name} はバッファ自身の値のため、外せる値はありません`;
      const why = bound.set(buffer, value);
      // A new language: the values looked up by it.
      if (why === undefined) this.sync(buffer, true);
      return why;
    }
    if (scope === "buffer" || scope === "window") {
      const values =
        scope === "buffer"
          ? this.mapOf(this.perBuffer, buffer.id)
          : this.mapOf(this.perWindow, window);
      if (value === undefined) values.delete(entry.key);
      else values.set(entry.key, value);
    } else {
      if (this.owner === undefined) return NO_OWNER;
      const language = this.languageFor(scope, buffer);
      this.ask(this.owner, entry.key, value, language);
    }
    // A buffer's language is what its language values are looked up by.
    if (entry.backing || entry.key === "editor.language") {
      const changed = !entry.backing;
      if (scope === "buffer") this.sync(buffer, changed);
      else for (const one of this.buffers.values()) this.sync(one, changed);
    }
    return undefined;
  }

  /** Write a value to its setting's file (`--persist`), the global one or the buffer's language's; rejects with why not. */
  persist(
    name: string,
    value: SettingValue | undefined,
    scope: FileScope,
    buffer: TextBuffer,
  ): Promise<void> {
    if (this.owner === undefined)
      return Promise.reject(
        new Refusal("ここには設定ファイルがないため、書き込めません"),
      );
    const why = this.refusal(name, value, scope);
    if (why !== undefined) return Promise.reject(new Refusal(why));
    return this.owner.persist(name, value, this.languageFor(scope, buffer));
  }

  /** The language a value of `scope` is written for: the buffer's, or every one. */
  private languageFor(scope: SettingScope, buffer: TextBuffer) {
    return scope === "language" ? this.languageOf(buffer) : undefined;
  }

  private mapOf<K>(
    maps: Map<K, Map<string, SettingValue>>,
    key: K,
  ): Map<string, SettingValue> {
    let values = maps.get(key);
    if (!values) {
      values = new Map<string, SettingValue>();
      maps.set(key, values);
    }
    return values;
  }

  /** The values set at a buffer's and a window's scope, to keep them over a page made anew. */
  locals(): LocalValues {
    const out = (maps: Map<number, Map<string, SettingValue>>) =>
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
      maps: Map<number, Map<string, SettingValue>>,
      kept: LocalValues["buffers"],
      scope: LocalScope,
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

/** What a bound setting is read from and set through (`OptionStore.bind`). */
export interface OptionBinding {
  get(buffer: TextBuffer): SettingValue;
  /** Set it, or why not. */
  set(buffer: TextBuffer, value: SettingValue): string | undefined;
}

/** Why a fact of the buffer (`editor.line_ending`, `editor.bom`) is not set. */
function readOnly(name: string): string {
  return `${name} はファイルから読んだままの値で、表示するだけです。設定はできません`;
}

/** Why a store with no main behind it (a sheet's command line) sets nothing for the whole run. */
const NO_OWNER =
  "ここでは全体や言語ごとの設定を変えられません。エディタのペーンで :setglobal か :setlanguage を実行してください";
