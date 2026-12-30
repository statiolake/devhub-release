/**
 * A document of `settings.toml` read, held to its rules and written, as what is
 * declared of each key says (`declare.ts`): the one walk of each kind.
 */

import { isRecord } from "../record.js";
import { ConfigError } from "../configError.js";
import {
  eachKey,
  isRefusedKey,
  settingValueRefusal,
  settledSetting,
  type ConfigSetting,
  type DeclaredKey,
  type TableKeys,
  type TableOfValues,
  type ValueRefusal,
  type WrongAt,
} from "./declare.js";
import { spelled, type TomlPath } from "../tomlPath.js";

export function refuseValue(refusal: ValueRefusal, path: TomlPath): never {
  throw new ConfigError({
    code: refusal.code,
    path: [...path, ...(refusal.at ?? [])],
    ...(refusal.hint === undefined ? {} : { hint: refusal.hint }),
  });
}

export function requireTable(
  value: unknown,
  path: TomlPath,
): Record<string, unknown> {
  if (!isRecord(value)) refuseValue({ code: "invalid_type" }, path);
  return value as Record<string, unknown>;
}

let keyObserver:
  | ((prefix: string, allowed: readonly string[]) => void)
  | undefined;

/**
 * Runs `body` with `observer` told of each table the parser checks and the keys
 * it allows there: the parser's own lists, for the coverage test of
 * `/devhub-config` (`configReference.test.ts`).
 */
export function observeConfigKeys<T>(
  observer: (prefix: string, allowed: readonly string[]) => void,
  body: () => T,
): T {
  const previous = keyObserver;
  keyObserver = observer;
  try {
    return body();
  } finally {
    keyObserver = previous;
  }
}

function checkKeys(
  one: TableKeys,
  table: Record<string, unknown>,
  prefix: TomlPath,
): void {
  const allowed = Object.keys(eachKey(one, () => true));
  keyObserver?.(spelled(prefix), allowed);
  for (const key of Object.keys(table)) {
    if (allowed.includes(key)) continue;
    refuseValue(one.stray?.(key) ?? { code: "unknown_key" }, [...prefix, key]);
  }
}

function saysNothing(one: { readonly unsaid?: unknown }, value: unknown) {
  return (
    one.unsaid !== undefined &&
    (value === one.unsaid ||
      (typeof value === "object" &&
        value !== null &&
        Object.keys(value).length === 0))
  );
}

function ruled(
  one: Pick<TableKeys, "rule">,
  values: unknown,
  path: TomlPath,
): ValueRefusal | undefined {
  return one.rule?.(values as never, path);
}

/**
 * What the file has at `path` as `one` declares it (undefined: the key is not
 * there): each key one that is declared, each value one its declaration takes.
 * `beside`: the table it is in. Throws the first refusal.
 */
export function readValue(
  one: DeclaredKey,
  written: unknown,
  path: TomlPath,
  beside?: TableOfValues,
): unknown {
  if (one.kind === "setting") return readSetting(one, written, path, beside);
  if (one.kind === "own")
    return written === undefined ? undefined : one.read(written, path);
  if (isLeftOut(one, written)) return undefined;
  const values =
    one.kind === "table"
      ? readKeys(one, written, path)
      : one.kind === "named"
        ? readNamed(one, written, path)
        : readEntries(one, written, path);
  const refusal = ruled(one, values, path);
  if (refusal !== undefined) refuseValue(refusal, path);
  return one.kind === "named" && saysNothing(one, values) ? undefined : values;
}

function isLeftOut(one: DeclaredKey, value: unknown): boolean {
  return value === undefined && one.kind === "table" && one.optional === true;
}

function readSetting(
  setting: ConfigSetting,
  written: unknown,
  path: TomlPath,
  beside: TableOfValues | undefined,
): unknown {
  if (written === undefined) {
    if (setting.default !== undefined) return setting.default;
    const refusal = settingValueRefusal(setting, undefined, path, beside);
    if (refusal !== undefined) refuseValue(refusal, path);
    return undefined;
  }
  const read = settledSetting(setting, written, path, beside);
  if (read.kind === "refused") refuseValue(read.refusal, path);
  return saysNothing(setting, read.value) ? undefined : read.value;
}

function readKeys(
  one: TableKeys,
  written: unknown,
  path: TomlPath,
): Record<string, unknown> {
  const table = requireTable(written ?? {}, path);
  checkKeys(one, table, path);
  return eachKey(one, (inner, key) =>
    readValue(inner, table[key], [...path, key], table),
  );
}

function readNamed(
  one: Extract<DeclaredKey, { each: DeclaredKey }>,
  written: unknown,
  path: TomlPath,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(requireTable(written ?? {}, path)).map(([name, value]) => {
      const at = [...path, name];
      const refusal = one.named?.(name);
      if (refusal !== undefined) refuseValue(refusal, at);
      return [name, readValue(one.each, value, at)];
    }),
  );
}

function readEntries(
  one: Extract<DeclaredKey, { entry: unknown }>,
  written: unknown,
  path: TomlPath,
): readonly unknown[] {
  if (written === undefined) {
    if (one.required === true)
      refuseValue({ code: "missing_required_field" }, path);
    return one.default ?? [];
  }
  if (!Array.isArray(written)) refuseValue({ code: "invalid_type" }, path);
  return (written as readonly unknown[]).map((value, index) =>
    readValue(one.entry, value, [...path, index]),
  );
}

/** The first of `value`, what the settings have at `path`, that what is declared of it does not take. */
export function wrongIn(
  one: DeclaredKey,
  value: unknown,
  path: TomlPath,
  beside?: TableOfValues,
): WrongAt | undefined {
  if (one.kind === "setting") {
    const refusal = settingValueRefusal(one, value, path, beside);
    return refusal === undefined ? undefined : { path, refusal };
  }
  if (one.kind === "own")
    return value === undefined ? undefined : one.wrong?.(value, path);
  if (isLeftOut(one, value)) return undefined;
  const inner = wrongInside(one, value, path);
  if (inner !== undefined) return inner;
  const refusal = ruled(one, value ?? (one.kind === "list" ? [] : {}), path);
  return refusal === undefined ? undefined : { path, refusal };
}

function wrongInside(
  one: Extract<
    DeclaredKey,
    { keys: unknown } | { each: unknown } | { entry: unknown }
  >,
  value: unknown,
  path: TomlPath,
): WrongAt | undefined {
  if (one.kind === "list") {
    for (const [index, entry] of ((value ?? []) as unknown[]).entries()) {
      const wrong = wrongIn(one.entry, entry, [...path, index]);
      if (wrong !== undefined) return wrong;
    }
    return undefined;
  }
  const values = (value ?? {}) as Readonly<Record<string, unknown>>;
  if (one.kind === "named") {
    for (const [name, inner] of Object.entries(values)) {
      const at = [...path, name];
      const refusal = one.named?.(name);
      if (refusal !== undefined) return { path: at, refusal };
      const wrong = wrongIn(one.each, inner, at);
      if (wrong !== undefined) return wrong;
    }
    return undefined;
  }
  for (const [key, inner] of Object.entries(one.keys)) {
    if (isRefusedKey(inner)) continue;
    const wrong = wrongIn(inner, values[key], [...path, key], values);
    if (wrong !== undefined) return wrong;
  }
  return undefined;
}

/** `value` as the file says it: each key that has a value, a default too; undefined: it has none. */
export function documentOf(one: DeclaredKey, value: unknown): unknown {
  if (one.kind === "setting") {
    const stated = value ?? one.unsaid;
    return one.alone === true && Array.isArray(stated) && stated.length === 1
      ? (stated as unknown[])[0]
      : stated;
  }
  if (one.kind === "own")
    return value === undefined ? undefined : one.document(value);
  if (one.kind === "list")
    return (value as readonly unknown[]).map((entry) =>
      documentOf(one.entry, entry),
    );
  // A table none of whose keys has a value has none either.
  if (value === undefined && one.kind === "table") return undefined;
  const values = (value ?? {}) as Readonly<Record<string, unknown>>;
  return one.kind === "named"
    ? Object.fromEntries(
        Object.entries(values).map(([name, inner]) => [
          name,
          documentOf(one.each, inner),
        ]),
      )
    : eachKey(one, (inner, key) => documentOf(inner, values[key]));
}
