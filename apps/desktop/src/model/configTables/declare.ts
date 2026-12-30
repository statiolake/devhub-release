/**
 * What `settings.toml` says, each key of it once
 * (`docs/decisions/settings.md`).
 *
 * Each `[table]` and each list of things is a declaration in this folder. A
 * declaration says what the value is, what it is without the key, what it means
 * and how its row reads. The rest derives from it: the type (`ValuesOf`), the
 * reading, the check of a save and the writing (`fileValues.ts`), the keys
 * refused by name (`retiredKeysOf`), the entry `/devhub-config` gives Agents
 * (`configReference.ts`) and the row in the Settings window
 * (`settings/SettingRow.tsx`).
 *
 * What stays written by hand, in `config.ts`: the rules between two tables, and
 * what a part of the settings is where it is not what the file says.
 *
 * Pure: the Settings window reads the declarations too.
 */

import { ok, refused, type Result } from "../result.js";
import type { ValidationCode } from "../configError.js";
import {
  checkValue,
  describeSchema,
  isOfKind,
  type Schema,
  type ValueOf,
} from "../schema.js";
import { joined } from "../japaneseSpacing.js";
import type { SecretUse } from "../secretUse.js";
import type { TomlPath } from "../tomlPath.js";
import { referencesIn } from "./secretReferences.js";

export const BACK_TO_DEFAULT = "既定に戻すにはキーを消してください。";

/** What a permission does while its value cannot be read, `does` a sentence without its stop. */
export const closedWhileUnread = (does: string): string =>
  `読み取れないあいだは、${does}（DevHub の既定は使いません）。`;

export interface ValueRefusal {
  readonly code: ValidationCode;
  /** Where in the value, for one part of it. */
  readonly at?: TomlPath;
  /** `ConfigDiagnostic.hint`. */
  readonly hint?: string;
}

export type TableOfValues = Readonly<Record<string, unknown>>;

export interface SettingFields<V> {
  /** The value without the key; absent: the key may be unset, and what that means is in `means` or the row's `help`. */
  readonly default?: V;
  /** The key cannot be left out: there is no value that would be what its author meant. */
  readonly required?: true;
  /** What a key that is left out of the values is, and one that says just that: `false` of a switch few entries have. */
  readonly unsaid?: V;
  /**
   * What it does that its row's `help` does not say, for an Agent: the
   * reference is this and then the `help`, so each thing is said in one of
   * them.
   */
  readonly means?: string;
  /** What its type is that the schema, `takes` and the row's `unit` do not say, after the type. */
  readonly typeNote?: string;
  readonly example: V;
  /** True of this machine only (a path, a program): what the reference warns of when the file is copied. */
  readonly machine?: true;
  /**
   * The code of a value of the right kind it does not take: by the schema (a
   * number out of its bounds, a word that is not one of an enumeration's), or
   * by its `rule`, which names the code itself; absent: `invalid_type`, as
   * another kind of value always is. A function: the refusal of any value the
   * schema does not take, for a key whose refusal says more than its code;
   * `beside`: the table the key is in, where the whole of it is read.
   */
  readonly refused?:
    | ValidationCode
    | ((value: unknown, beside?: TableOfValues) => ValueRefusal);
  /** A list the file may give as its one entry alone: `in = "global"`. */
  readonly alone?: true;
  /**
   * What it takes, as its refusal says it: a noun phrase, where the schema says
   * too little of it.
   */
  readonly takes?: string;
  /**
   * Why a value the schema takes, at `path` in the file, is refused all the
   * same.
   */
  rule?(value: V, path: TomlPath): ValueRefusal | undefined;
  /** What is kept of a value as written (undefined: as if the key were unset); absent: all of it. */
  kept?(value: V): V | undefined;
  /**
   * Set on a key whose value is a secret's reference, or a list of them: what
   * the secret at `at` is for. It is what holds the value to a reference, so a
   * key that takes one says it here, and everything that goes over the
   * settings' secrets finds it.
   */
  secret?(at: SecretAt): SecretUse;
  /**
   * Set where the person may have written a key in plain text, though it is
   * not taken there: a variable's value, by its name, or a program's
   * arguments (`profileSecrets.ts`). A page is not sent it and a save adds none.
   */
  readonly mayHoldKey?: true;
  /** Set on a key that opens something: what it is while what the file has for it cannot be read. */
  readonly permission?: PermissionFields<V>;
  /** Its row in the Settings window; absent: it has none, and is set in the file. */
  readonly row?: SettingRowWords;
}

export interface SecretAt {
  readonly ref: string;
  readonly path: TomlPath;
  /** The text at `key` of the list's entry it is in; undefined: it has none, or it is in no list. */
  said(key: string): string | undefined;
}

/**
 * A key that opens something: its value lets someone other than the person (an
 * Agent, a program on another machine, another device) do more than the least
 * the key can mean (`PERMISSIONS`, `configPermissions.ts`).
 */
export interface PermissionFields<V> {
  /**
   * The least it can mean. `written` is what the file has there, for a key
   * whose strictest reading keeps what of it can be read; undefined when
   * nothing of it is known.
   */
  closed(written: unknown): V;
  /** What says so, after what the key's problem says of the key. */
  readonly said: string;
  /** What it lets do with no value, for a key with no `default`: what a question says it becomes. */
  readonly unset?: string;
}

/** How a setting's row reads, and what its field takes. */
export interface SettingRowWords {
  readonly label: string;
  /** What its control is called, where the label is read under its group's heading and says too little alone. */
  readonly name?: string;
  /** The sentence under the label, for what the label cannot say. */
  readonly help?: string;
  readonly unit?: string;
  /** The least and the most a number's field takes, where the file takes more than anyone would type. */
  readonly least?: number;
  readonly most?: number;
  /** What each value of an enumeration is called, in the popup's order; absent: as it is written. */
  readonly values?: Readonly<Record<string, string>>;
  /**
   * What adds an entry to a list whose order is its meaning, in the words of
   * the thing added: the row has a field for each entry. Absent: a list is
   * one field, its entries divided by commas.
   */
  readonly add?: string;
  /** What its field shows when it is empty; absent: the setting's default. */
  readonly placeholder?: string;
  /** Its field is empty while the setting is at its default, and emptying it sets the default. */
  readonly emptyAtDefault?: true;
  /** Its field's text is code. */
  readonly mono?: true;
  /** Its field's text is short. */
  readonly narrow?: true;
  /** Space around what is typed is not part of the value. */
  readonly trimmed?: true;
  /** Why the text typed is not a value; absent: the sentence of its refusal. */
  refused?(typed: string): string | undefined;
}

export type ConfigSetting = {
  readonly kind: "setting";
  readonly schema: Schema;
} & SettingFields<unknown>;

/**
 * A key DevHub refuses by name: `removed`, why it went; `moved`, where what it
 * held is written now. Each is Japanese sentences, each ending in 「。」, said
 * once for every key of its kind. In a table it stands where the key's
 * declaration was.
 */
export type RefusedKey =
  | { readonly kind: "removed"; readonly removed: string }
  | {
      readonly kind: "moved";
      readonly moved: string | ((path: readonly string[]) => string);
    };

export function isRefusedKey(one: DeclaredKey | RefusedKey): one is RefusedKey {
  return one.kind === "removed" || one.kind === "moved";
}

export type DeclaredKey =
  | ConfigSetting
  | TableKeys
  | NamedKeys
  | Entries
  | OwnValue<unknown>;

/** What is said of a part of the file for an Agent, over its keys (`/devhub-config`). */
export interface Section {
  /** The header of a section of its own: `[[ssh.keys]]`; absent: `[<name>]` of a part of the top level, else its keys are its table's. */
  readonly header?: string;
  /** Where the longer explanation is, relative to the repository root. */
  readonly docs?: string;
  /** What is said once of it, before its keys. */
  readonly note?: string;
}

interface RuledSection extends Section {
  rule?(values: never, path: TomlPath): ValueRefusal | undefined;
}

/** The keys of a table, in the order they are written. */
export interface TableKeys extends RuledSection {
  readonly kind: "table";
  readonly keys: Readonly<Record<string, DeclaredKey | RefusedKey>>;
  /** The table may be left out: the values have none then, and its rule asks nothing of it. */
  readonly optional?: true;
  /** What is said of a key that is none of `keys`; undefined, or absent: that DevHub does not know it. */
  stray?(key: string): ValueRefusal | undefined;
}

/** What is said for an Agent of a key that is more than one value, in one entry instead of one for each of its parts. */
export interface SaidOfKey {
  readonly means?: string;
  readonly type?: string;
  readonly example?: unknown;
}

/** A table whose keys are names the person gives (`env`, `[themes.<name>]`). */
export interface NamedKeys extends RuledSection, SaidOfKey {
  readonly kind: "named";
  readonly each: DeclaredKey;
  named?(name: string): ValueRefusal | undefined;
  /** The values leave the table out where nothing is in it. */
  readonly unsaid?: Readonly<Record<string, never>>;
}

/** A list of things (`[[ssh.keys]]`). */
export interface Entries extends RuledSection {
  readonly kind: "list";
  readonly entry: TableKeys | OwnValue<unknown>;
  /** What there is without the key; absent: nothing. */
  readonly default?: readonly unknown[];
  /** The list cannot be left out: an empty one means something, and is written. */
  readonly required?: true;
}

/** A value whose keys hang on what it says, with a reader of its own. Unset without the key. */
export interface OwnValue<V> extends SaidOfKey {
  readonly kind: "own";
  /** What is written at `path`; throws the refusal (`fileValues.ts`, `refuse`). */
  read(written: unknown, path: TomlPath): V;
  // As methods, so that a declaration of one kind of value is a `DeclaredKey`.
  wrong?(value: V, path: TomlPath): WrongAt | undefined;
  document(value: V): unknown;
  /** Every key it may have, for what lists the keys of the file. */
  readonly keysSaid?: TableKeys;
}

/** What is refused, and where in the file. */
export interface WrongAt {
  readonly path: TomlPath;
  readonly refusal: ValueRefusal;
}

export interface ConfigTable extends TableKeys {
  readonly name: string;
}

/** A part of the file's top level: a table, or things by name or in a list. */
export type ConfigPart = (TableKeys | NamedKeys | Entries) & {
  readonly name: string;
};

/** One declaration, its default and its example held to its schema. */
export function setting<
  const S extends Schema,
  const F extends SettingFields<ValueOf<S>>,
>(schema: S, fields: F): { readonly kind: "setting"; readonly schema: S } & F {
  return { kind: "setting", schema, ...fields };
}

export type ValuesOf<D> = D extends { readonly schema: infer S }
  ? ValueOf<S>
  : D extends TableKeys
    ? TableValues<D>
    : D extends { readonly each: infer E }
      ? Readonly<Record<string, ValuesOf<E>>>
      : D extends { readonly entry: infer E }
        ? readonly ValuesOf<E>[]
        : D extends { read(written: unknown, path: TomlPath): infer V }
          ? V
          : never;

/** Whether the values leave a key declared as `D` out while it is unset. */
type MayBeUnset<D> = D extends { readonly unsaid: unknown }
  ? true
  : D extends { readonly optional: true }
    ? true
    : D extends
          | { readonly default: unknown }
          | { readonly required: true }
          | { readonly keys: unknown }
          | { readonly each: unknown }
          | { readonly entry: unknown }
      ? false
      : true;

type KeysOf<K, Unset extends boolean> = {
  [P in keyof K]: K[P] extends RefusedKey
    ? never
    : MayBeUnset<K[P]> extends Unset
      ? P
      : never;
}[keyof K];

/** The table's values, by key. One that may be unset is there only when it is set. */
export type TableValues<T extends Pick<TableKeys, "keys">> = {
  readonly [K in KeysOf<T["keys"], false>]: ValuesOf<T["keys"][K]>;
} & {
  readonly [K in KeysOf<T["keys"], true>]?: ValuesOf<T["keys"][K]>;
};

/** `table` with a `rule` that reads its values as `table` declares them. */
export function ruled<const T extends TableKeys>(
  table: T,
  rule: (values: TableValues<T>, path: TomlPath) => ValueRefusal | undefined,
): T & { readonly rule: typeof rule } {
  return { ...table, rule };
}

/** The path of a key in the file: its tables' names, then its own. */
export type KeyPath = readonly string[];

/** What stands in a `KeyPath` for a name the person gives, and for an entry's place in its list. */
export const ANY_NAME = "*";
export const ANY_ENTRY = "[]";

/** Each key under `one` that is a setting or retired, with its path in the file. */
function keysOf(
  one: DeclaredKey | RefusedKey,
  at: KeyPath,
): readonly (readonly [KeyPath, ConfigSetting | RefusedKey])[] {
  if (one.kind === "setting" || isRefusedKey(one)) return [[at, one]];
  return partsOf(one).flatMap(([steps, inner]) =>
    keysOf(inner, [...at, ...steps]),
  );
}

/** What is right under `one`, each with the path from it: a table's keys, a name's or an entry's part, or the keys only said of a value. */
export function partsOf(
  one: Exclude<DeclaredKey, ConfigSetting>,
): readonly (readonly [KeyPath, DeclaredKey | RefusedKey])[] {
  if (one.kind === "table")
    return Object.entries(one.keys).map(([key, inner]) => [[key], inner]);
  if (one.kind === "named") return [[[ANY_NAME], one.each]];
  if (one.kind === "list") return [[[ANY_ENTRY], one.entry]];
  return one.keysSaid === undefined ? [] : [[[], one.keysSaid]];
}

/** Where what is under `part` is: a part of the top level under its name. */
function rootOf(part: DeclaredKey): KeyPath {
  return "name" in part && typeof part.name === "string" ? [part.name] : [];
}

export function settingsOf(
  part: DeclaredKey,
): readonly (readonly [KeyPath, ConfigSetting])[] {
  return keysOf(part, rootOf(part)).filter(
    (entry): entry is readonly [KeyPath, ConfigSetting] =>
      entry[1].kind === "setting",
  );
}

/** What is declared at `path` under `one`; undefined: nothing, or a retired key. */
export function declaredAt(
  one: DeclaredKey,
  path: TomlPath,
): DeclaredKey | undefined {
  const [step, ...rest] = path;
  if (step === undefined) return one;
  if (one.kind === "table") {
    const inner = Object.hasOwn(one.keys, step) ? one.keys[step] : undefined;
    return inner === undefined || isRefusedKey(inner)
      ? undefined
      : declaredAt(inner, rest);
  }
  if (one.kind === "named") return declaredAt(one.each, rest);
  if (one.kind === "list") return declaredAt(one.entry, rest);
  return one.kind === "own" && one.keysSaid !== undefined
    ? declaredAt(one.keysSaid, path)
    : undefined;
}

export function refusedKeysOf(
  part: DeclaredKey,
): readonly (readonly [KeyPath, RefusedKey])[] {
  return keysOf(part, rootOf(part)).flatMap(([path, one]) =>
    one.kind === "setting" ? [] : [[path, one] as const],
  );
}

export function retiredKeysOf(part: DeclaredKey): Record<string, RefusedKey> {
  return Object.fromEntries(
    refusedKeysOf(part).map(([path, one]) => [
      path.map((step) => (step === ANY_ENTRY ? ANY_NAME : step)).join("."),
      one,
    ]),
  );
}

export function permissionsOf(
  part: DeclaredKey,
): readonly (readonly [KeyPath, PermissionFields<unknown>])[] {
  return settingsOf(part).flatMap(([path, one]) =>
    one.permission === undefined ? [] : [[path, one.permission] as const],
  );
}

/** What `of` gives for each key of a table but its retired ones, by key; undefined: left out. */
export function eachKey(
  { keys }: TableKeys,
  of: (one: DeclaredKey, key: string) => unknown,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(keys).flatMap(([key, one]) => {
      if (isRefusedKey(one)) return [];
      const value = of(one, key);
      return value === undefined ? [] : [[key, value] as const];
    }),
  );
}

export function defaultOf(one: DeclaredKey): unknown {
  if (one.kind === "setting") return one.default;
  if (one.kind === "table")
    return one.optional === true ? undefined : eachKey(one, defaultOf);
  if (one.kind === "named") return one.unsaid === undefined ? {} : undefined;
  return one.kind === "list" ? (one.default ?? []) : undefined;
}

export function defaultsOf<P extends TableKeys | NamedKeys | Entries>(
  part: P,
): ValuesOf<P> {
  return defaultOf(part) as ValuesOf<P>;
}

export function settingValueRefusal(
  setting: ConfigSetting,
  value: unknown,
  path: TomlPath = [],
  beside?: TableOfValues,
): ValueRefusal | undefined {
  if (value === undefined && setting.default === undefined)
    return setting.required === undefined
      ? undefined
      : { code: "missing_required_field" };
  if (checkValue(setting.schema, value).kind === "ok") {
    const refusal =
      (setting.secret === undefined ? undefined : referencesIn(value, path)) ??
      setting.rule?.(value, path);
    // A rule that says nothing of the value itself, of a key that says what it takes.
    return refusal === undefined ||
      refusal.hint !== undefined ||
      refusal.at !== undefined ||
      setting.takes === undefined
      ? refusal
      : { ...refusal, hint: takesSentence(setting) };
  }
  const { refused = "invalid_type" } = setting;
  if (typeof refused === "function") return refused(value, beside);
  return {
    code: isOfKind(setting.schema, value) ? refused : "invalid_type",
    hint: takesSentence(setting),
  };
}

function takesSentence({ takes, schema }: ConfigSetting): string {
  return joined("書けるのは", takes ?? describeSchema(schema), "です。");
}

/** The steps of a declared path as the person reads them: `ANY_NAME` is `<name>`. */
export function shownSteps(steps: readonly string[]): string[] {
  return steps.map((step) => (step === ANY_NAME ? "<name>" : step));
}

function headerOf(path: KeyPath): string {
  const named = (steps: KeyPath) => shownSteps(steps).join(".");
  return path.at(-1) === ANY_ENTRY
    ? `[[${named(path.slice(0, -1))}]]`
    : `[${named(path)}]`;
}

/**
 * What the settings of `table` that are refused by `code` take, table by
 * table: what a refusal says the rule was, whichever of them was wrong.
 */
export function takenSentence(table: ConfigPart, code: ValidationCode): string {
  const byTable = new Map<string, string[]>();
  for (const [path, one] of settingsOf(table)) {
    if (one.refused !== code) continue;
    const at = headerOf(path.slice(0, -1));
    const key = `\`${path[path.length - 1]}\``;
    const takes = joined(key, "は", one.takes ?? describeSchema(one.schema));
    byTable.set(at, [...(byTable.get(at) ?? []), takes]);
  }
  return [...byTable]
    .map(([at, keys]) => joined(`\`${at}\``, "の", keys.join("、"), "です。"))
    .join("");
}

/**
 * What `setting` is with `written` as its value, at `path` in the file or in
 * its row's field: the value kept of it, or why it is refused.
 */
export function settledSetting(
  setting: ConfigSetting,
  written: unknown,
  path: TomlPath = [],
  beside?: TableOfValues,
): Result<unknown, ValueRefusal> {
  const given =
    setting.alone === true && !Array.isArray(written) ? [written] : written;
  const checked = checkValue(setting.schema, given);
  const value =
    checked.kind === "refused"
      ? given
      : setting.kept === undefined
        ? checked.value
        : setting.kept(checked.value);
  const refusal = settingValueRefusal(setting, value, path, beside);
  return refusal === undefined ? ok(value) : refused(refusal);
}

/** Whether an Agent can be sent `text`: it says something, and no NUL ends it early. */
export function isSendable(text: string): boolean {
  return text.trim() !== "" && !text.includes("\0");
}
