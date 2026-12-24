/**
 * Every key `settings.toml` takes, as the `/devhub-config` skill states it
 * (`main/agent/configSkill.ts`): what is declared of each (`SETTINGS_FILE`),
 * in the order the file is written.
 */

import {
  ANY_ENTRY,
  ANY_NAME,
  defaultOf,
  type ConfigSetting,
  type DeclaredKey,
  type KeyPath,
  type RefusedKey,
  type Section,
} from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { describeSchema, type Schema } from "./schema.js";
import { renderValue, type TomlValue } from "./tomlValue.js";

export interface ConfigKeyReference {
  /**
   * Its path: `a.b` a key, `a[].b` a key of each entry of the array of tables
   * `[[a]]`, `a.*.b` a key of a table whose name is the person's (a theme, an
   * action id).
   */
  readonly key: string;
  /** Its TOML type and what it may be. */
  readonly type: string;
  /** What it is without the key, as TOML; absent: unset (what that means is in `means`). */
  readonly default?: string;
  /** One or two sentences. */
  readonly means: string;
  /** A value it may take, as TOML. */
  readonly example: string;
  /** True of this machine only (a path, a program): check it after copying the file to another. */
  readonly machine?: true;
}

export interface ConfigSectionReference {
  /** The table as the file spells its header, e.g. `[general]`, `[[agent_profiles]]`. */
  readonly header: string;
  /** Where the longer explanation is, relative to the repository root. */
  readonly docs?: string;
  /** What is said once under the header, before the keys. */
  readonly note?: string;
  readonly keys: readonly ConfigKeyReference[];
}

export const CONFIG_REFERENCE: readonly ConfigSectionReference[] =
  Object.entries(SETTINGS_FILE.keys).flatMap(([name, part]) =>
    "schema" in part
      ? [{ header: "(top level)", keys: [settingReference([name], part)] }]
      : sectionsOf({ header: `[${name}]`, ...part }, part, [name]),
  );

/** Every entry, in the order above. */
export function configKeyReferences(): ConfigKeyReference[] {
  return CONFIG_REFERENCE.flatMap((section) => section.keys);
}

/** The section of `one`, which is at `path`, and after it those of what is in it with a header of its own. */
function sectionsOf(
  { header, docs, note }: Section & { readonly header: string },
  one: DeclaredKey,
  path: KeyPath,
): readonly ConfigSectionReference[] {
  const inner: ConfigSectionReference[] = [];
  const keys = entriesOf(one, path, (part, at) =>
    inner.push(...sectionsOf(part, part, at)),
  );
  return [
    {
      header,
      ...(docs === undefined ? {} : { docs }),
      ...(note === undefined ? {} : { note }),
      keys,
    },
    ...inner,
  ];
}

/** The entries of what is under `one`, but for a part with a section of its own, which `apart` is given. */
function entriesOf(
  one: DeclaredKey | RefusedKey,
  path: KeyPath,
  apart: (
    part: DeclaredKey & { readonly header: string },
    path: KeyPath,
  ) => void,
): readonly ConfigKeyReference[] {
  const under = (
    inner: DeclaredKey | RefusedKey,
    ...steps: string[]
  ): readonly ConfigKeyReference[] => {
    const at = [...path, ...steps];
    if (!hasSection(inner)) return entriesOf(inner, at, apart);
    apart(inner, at);
    return [];
  };
  if ("removed" in one || "moved" in one) return [];
  if ("schema" in one) return [settingReference(path, one)];
  if ("means" in one && one.means !== undefined)
    return [
      {
        key: keySaid(path),
        type: one.type ?? "table",
        ...defaultReference("each" in one ? defaultOf(one) : undefined),
        means: one.means,
        example: renderValue(one.example as TomlValue),
      },
    ];
  if ("keys" in one)
    return Object.entries(one.keys).flatMap(([key, inner]) =>
      under(inner, key),
    );
  if ("each" in one) return under(one.each, ANY_NAME);
  if ("entry" in one) return under(one.entry, ANY_ENTRY);
  return "keysSaid" in one && one.keysSaid !== undefined
    ? entriesOf(one.keysSaid, path, apart)
    : [];
}

function hasSection(
  one: DeclaredKey | RefusedKey,
): one is DeclaredKey & { readonly header: string } {
  return "header" in one && one.header !== undefined;
}

function keySaid(path: KeyPath): string {
  return path.join(".").replaceAll(`.${ANY_ENTRY}`, ANY_ENTRY);
}

/** The entry of the setting at `path`. */
function settingReference(
  path: KeyPath,
  setting: ConfigSetting,
): ConfigKeyReference {
  const { typeNote, takes, row, permission, required, alone } = setting;
  const note = typeNote ?? (takes === undefined ? undefined : `: ${takes}`);
  return {
    key: keySaid(path),
    type: [
      alone === true ? "string | string array" : typeName(setting.schema),
      row?.unit === undefined ? "" : `（${row.unit}）`,
      note === undefined ? "" : /^[:（]/u.test(note) ? note : ` ${note}`,
      required === true ? "（必須）" : "",
    ].join(""),
    ...defaultReference(setting.default ?? setting.unsaid),
    means: [
      setting.means,
      valuesCalled(setting),
      row?.help,
      permission === undefined ? undefined : `値を${permission.said}`,
    ]
      .filter((one) => one !== undefined)
      .join(""),
    example: renderValue(setting.example as TomlValue),
    ...(setting.machine === undefined ? {} : { machine: true }),
  };
}

/** What the person's window calls each value of an enumeration, where that is not the value itself. */
function valuesCalled({ row }: ConfigSetting): string | undefined {
  const called = Object.entries(row?.values ?? {}).filter(
    ([value, label]) => value !== label,
  );
  return called.length === 0
    ? undefined
    : `${called.map(([value, label]) => `${value}: ${label}`).join("、")}。`;
}

/** What a key is without being there, where that is a value. */
function defaultReference(value: unknown): { readonly default?: string } {
  return value === undefined
    ? {}
    : { default: renderValue(value as TomlValue) };
}

/** A setting's type as the reference names it: TOML's word, and the values it is held to. */
function typeName(schema: Schema): string {
  switch (schema.type) {
    case "boolean":
      return "bool";
    case "number": {
      const name = schema.integer === true ? "int" : "number";
      const { minimum: least, maximum: most } = schema;
      if (least === undefined) return name;
      return most === undefined
        ? `${name} >= ${String(least)}`
        : `${name} ${String(least)}-${String(most)}`;
    }
    case "string":
      return "string";
    case "enum":
      return schema.values.map((one) => JSON.stringify(one)).join(" | ");
    case "words":
      return `string: comma-separated ${schema.of.map((one) => JSON.stringify(one)).join(" | ")}`;
    case "list":
      return schema.of.type === "string"
        ? "string array"
        : `string array of ${typeName(schema.of)}`;
    default:
      return describeSchema(schema);
  }
}
