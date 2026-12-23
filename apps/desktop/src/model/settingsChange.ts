/**
 * A change of the settings, as whoever makes it means it: this key to this
 * value, this entry of this list. It says nothing of the rest, so it can be
 * made to the settings as they are by then (`withEdits`): main does, for the
 * file, and the Settings window, for what it draws until main has answered.
 *
 * An entry of a list is known by what it is (`entryNames`), never by its
 * place: what somebody else added above it does not make it another one.
 */

import { isRecord } from "./record.js";
import type { Config } from "./config.js";
import { ConfigError } from "./configError.js";
import type { ResetRows } from "./settingsReset.js";
import type { TomlPath } from "./tomlPath.js";

/** A step to an entry of a list, by its name there (`entryNames`). */
export interface EntryStep {
  readonly entry: string;
}

/** Where a change is: the keys, and the entries of lists, down to it. */
export type SettingsPath = readonly (string | EntryStep)[];

/** One thing changed at a place. */
export type SettingsEdit =
  /** The key, or the entry, there is `value`. */
  | { readonly kind: "set"; readonly at: SettingsPath; readonly value: unknown }
  /** The key, or the entry, there goes. */
  | { readonly kind: "remove"; readonly at: SettingsPath }
  /** The list there has `value` too, before its entry `before`; last, without one. */
  | {
      readonly kind: "add";
      readonly at: SettingsPath;
      readonly value: unknown;
      readonly before?: string;
    }
  /** The entry there is before the entry `before` of its list; last, without one. */
  | {
      readonly kind: "move";
      readonly at: SettingsPath;
      readonly before?: string;
    };

/** One change of the Settings window: taken whole, or refused whole. */
export type SettingsChange =
  | { readonly kind: "edit"; readonly edits: readonly SettingsEdit[] }
  /** The settings of these rows are DevHub's defaults again (`settingsReset.ts`). */
  | { readonly kind: "reset"; readonly rows: ResetRows }
  /** The entry DevHub runs without, of the problem at this path, goes from the file. */
  | { readonly kind: "deleteLeftOut"; readonly path: TomlPath }
  /** The value in force is written in place of the one there that cannot be read. */
  | { readonly kind: "writeInForce"; readonly path: TomlPath };

/** What is at `P` in a `T`; `never`: `P` is no place of it. */
type ValueAt<T, P extends readonly string[]> = P extends readonly [
  infer K extends string,
  ...infer R extends readonly string[],
]
  ? K extends keyof T
    ? ValueAt<R extends readonly [] ? T[K] : NonNullable<T[K]>, R>
    : never
  : T;

/** The key at `at` is `value`; undefined: it is unset. */
export function setTo<const P extends readonly string[]>(
  at: P,
  value: ValueAt<Config, P>,
): SettingsEdit {
  return putAt(at, value);
}

/** `setTo`, where the place is known only as it runs (a row's declaration). */
export function putAt(at: SettingsPath, value: unknown): SettingsEdit {
  return value === undefined
    ? { kind: "remove", at }
    : { kind: "set", at, value };
}

/** What `one` says, whatever the order of its keys. */
function saying(one: unknown): string {
  return JSON.stringify(one, (_, value: unknown) =>
    isRecord(value)
      ? Object.fromEntries(
          Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : value,
  );
}

/** The name of one entry of a list: its `id`, the text it is, or all it says. */
export function listEntryName(one: unknown): string {
  if (typeof one === "string") return one;
  return typeof one === "object" &&
    one !== null &&
    "id" in one &&
    typeof one.id === "string"
    ? one.id
    : saying(one);
}

/**
 * The name of each entry of `list`, in order. Of entries that are the same
 * (two arguments), the second is the second of that name.
 */
export function entryNames(list: readonly unknown[]): readonly string[] {
  const seen = new Map<string, number>();
  return list.map((one) => {
    const name = listEntryName(one);
    const before = seen.get(name) ?? 0;
    seen.set(name, before + 1);
    return before === 0 ? name : `${name}\0${String(before)}`;
  });
}

/** What makes the list `before`, which is at `at`, the list `after`. */
export function listEdits(
  at: SettingsPath,
  before: readonly unknown[],
  after: readonly unknown[],
): readonly SettingsEdit[] {
  const edits: SettingsEdit[] = [];
  let list = before;
  /** Make it to the list too: what follows is said of the list as it is then. */
  const make = (edit: SettingsEdit) => {
    edits.push(edit);
    list = editedAt(list, edit.at.slice(at.length), edit) as typeof list;
  };
  const wanted = entryNames(after);
  // From the last, so that a second of a name is one still.
  for (const entry of [...entryNames(before)].reverse())
    if (!wanted.includes(entry))
      make({ kind: "remove", at: [...at, { entry }] });
  // From the end: what each is to stand before does by then.
  for (const [right, one] of [...after].reverse().entries()) {
    const names = entryNames(list);
    const stands = list.length - right;
    const name = listEntryName(one);
    const from = list.slice(0, stands).map(listEntryName).lastIndexOf(name);
    const next = names[stands];
    const place = next === undefined ? {} : { before: next };
    if (from === -1) make({ kind: "add", at, value: one, ...place });
    else {
      const entry = names[from]!;
      if (saying(list[from]) !== saying(one))
        make({ kind: "set", at: [...at, { entry }], value: one });
      if (from !== stands - 1)
        make({ kind: "move", at: [...at, { entry }], ...place });
    }
  }
  return edits;
}

/**
 * What makes the table `before`, which is at `at`, the table `after`: each key
 * that differs. A table of names in it is one value where they come in another
 * order (a name given another keeps its place).
 */
export function keyEdits(
  at: SettingsPath,
  before: object,
  after: object,
): readonly SettingsEdit[] {
  const [was, is] = [before, after].map(
    (one) => new Map<string, unknown>(Object.entries(one)),
  ) as [Map<string, unknown>, Map<string, unknown>];
  return [...new Set([...was.keys(), ...is.keys()])].flatMap((key) => {
    const [old, now] = [was.get(key), is.get(key)];
    if (saying(old) === saying(now)) return [];
    const there = [...at, key];
    if (Array.isArray(old) && Array.isArray(now))
      return listEdits(there, old, now);
    if (isRecord(old) && isRecord(now)) {
      const edits = keyEdits(there, old, now);
      const made = edits.reduce(
        (from, edit) => editedAt(from, edit.at.slice(there.length), edit),
        old as unknown,
      );
      if (
        Object.keys(made as object).join("\0") === Object.keys(now).join("\0")
      )
        return edits;
    }
    return [putAt(there, now)];
  });
}

/** `config` with each of `edits` made to it, in order; throws where one is of a thing that is not there. */
export function withEdits(
  config: Config,
  edits: readonly SettingsEdit[],
): Config {
  return edits.reduce(
    (from, edit) => editedAt(from, edit.at, edit) as Config,
    config,
  );
}

/** `value` with `edit` made at `place` under it. */
function editedAt(
  value: unknown,
  place: SettingsPath,
  edit: SettingsEdit,
): unknown {
  const [step, ...rest] = place;
  if (step === undefined) {
    if (edit.kind !== "add") throw new Error(`nothing is at ${named(edit)}`);
    const list = (value ?? []) as readonly unknown[];
    return placed(list, edit.value, edit.before);
  }
  const last = rest.length === 0;
  if (typeof step !== "string") {
    const list = (value ?? []) as readonly unknown[];
    const at = entryNames(list).indexOf(step.entry);
    if (at === -1) {
      if (last && edit.kind === "remove") return list;
      throw gone(edit);
    }
    const others = list.filter((_, index) => index !== at);
    if (last && edit.kind === "remove") return others;
    if (last && edit.kind === "move")
      return placed(others, list[at], edit.before);
    const next =
      last && edit.kind === "set" ? edit.value : editedAt(list[at], rest, edit);
    return list.map((one, index) => (index === at ? next : one));
  }
  const table = value as Readonly<Record<string, unknown>>;
  if (last && edit.kind === "set") return { ...table, [step]: edit.value };
  if (last && edit.kind === "remove")
    return Object.fromEntries(
      Object.entries(table).filter(([key]) => key !== step),
    );
  if (!last && table[step] === undefined) throw gone(edit);
  return { ...table, [step]: editedAt(table[step], rest, edit) };
}

/** `list` with `one` before the entry `before`; last, where none is said or that one is not there any more. */
function placed(
  list: readonly unknown[],
  one: unknown,
  before: string | undefined,
): readonly unknown[] {
  const found = before === undefined ? -1 : entryNames(list).indexOf(before);
  const at = found === -1 ? list.length : found;
  return [...list.slice(0, at), one, ...list.slice(at)];
}

const named = ({ at }: SettingsEdit): string =>
  at.map((step) => (typeof step === "string" ? step : step.entry)).join(".");

function gone(edit: SettingsEdit): ConfigError {
  return new ConfigError({
    code: "gone",
    path: edit.at.map((step) => (typeof step === "string" ? step : step.entry)),
  });
}
