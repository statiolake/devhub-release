/**
 * The settings that let someone other than the person do more: what each is
 * at its least, and what a change of the settings opens.
 */

import {
  interpretConfig,
  configDocument,
  type Config,
  defaultConfig,
} from "./config.js";
import {
  permissionsOf,
  type PermissionFields,
} from "./configTables/declare.js";
import { CONFIG_SCHEMA_VERSION, SETTINGS_FILE } from "./configTables/index.js";
import { changeLine } from "./settingsDiff.js";
import { renderValue, valuesEqual, type TomlValue } from "./tomlValue.js";
import { itemAt, spelled, startsWith, type TomlPath } from "./tomlPath.js";

export const TO_THE_STRICTEST = "デフォルトではなく、いちばん厳しい値に";
const CLOSED_TO = `許可にあたる設定は、${TO_THE_STRICTEST}します`;

/** An entry of the file and what a change does to it, said in a line. */
export interface ChangedEntry {
  readonly path: TomlPath;
  readonly line: string;
}

export interface Permission extends PermissionFields<unknown> {
  readonly path: readonly string[];
  closed(written: unknown): TomlValue;
}

/**
 * Every key that opens something, as its declaration says (`permission`). One
 * rule for all of them (`docs/secrets.md`, "What the settings permit"): DevHub's default is for a file
 * that does not have the key, never for a key, a table it is in, or a file that
 * cannot be read.
 *
 * `configReference.test.ts` holds each to what its entry says.
 */
const PERMISSIONS: readonly Permission[] = permissionsOf(SETTINGS_FILE).map(
  ([path, one]) => ({
    ...one,
    path,
    closed: (written) => one.closed(written) as TomlValue,
  }),
);

/** Every permission's key, as the file spells it: for what holds the list to the keys the file takes. */
export const PERMISSION_KEYS: readonly string[] = PERMISSIONS.map((one) =>
  spelled(one.path),
);

/** Every permission at its strictest value, as the file would write them. */
export function closedPermissions(): string {
  return closedList(PERMISSIONS);
}

function closedList(permissions: readonly Permission[]): string {
  return permissions
    .map(
      (one) => `${spelled(one.path)} = ${renderValue(one.closed(undefined))}`,
    )
    .join("、");
}

/**
 * The least the entry at `segments` of `document` can mean, when it opens
 * something: where it is put (`at`), what is put there, and the sentence that
 * says so. It is asked of a permission or something in one, of a table that
 * holds some, and of the document itself (no segment). Undefined: an entry that
 * opens nothing, which is taken out and reads as its default.
 */
export function closedEntry(
  document: unknown,
  segments: TomlPath,
):
  | {
      readonly at: TomlPath;
      readonly value: TomlValue;
      readonly said: string;
      /** The permissions it closes. */
      readonly permissions: readonly Permission[];
    }
  | undefined {
  const own = PERMISSIONS.find((one) => startsWith(segments, one.path));
  if (own !== undefined) {
    const value = own.closed(itemAt(document, own.path));
    return { at: own.path, value, said: own.said, permissions: [own] };
  }
  const held = PERMISSIONS.filter((one) => startsWith(one.path, segments));
  if (held.length === 0) return undefined;
  const table: Record<string, TomlValue> = {};
  for (const one of held) {
    const steps = one.path.slice(segments.length);
    let node = table;
    for (const step of steps.slice(0, -1))
      node = (node[step] ??= {}) as Record<string, TomlValue>;
    node[steps[steps.length - 1] as string] = one.closed(undefined);
  }
  return {
    at: segments,
    value: table,
    said: `読み取れないあいだ、この中の${CLOSED_TO}: ${closedList(held)}。`,
    permissions: held,
  };
}

/**
 * Those of `permissions` that allow more at DevHub's default than as `stated`,
 * a document that states every key (`configDocument`), has them. Of two values
 * that are neither the least, nothing says which allows more, so it counts as
 * more.
 */
export function loosenedBy(
  permissions: readonly Permission[],
  stated: Record<string, TomlValue>,
): readonly ChangedEntry[] {
  const defaults = configDocument(defaultConfig());
  return permissions.flatMap((permission): ChangedEntry[] => {
    const now = itemAt(stated, permission.path) as TomlValue | undefined;
    const becomes = itemAt(defaults, permission.path) as TomlValue | undefined;
    const least = permission.closed(now);
    if (valuesEqual(now, becomes) || valuesEqual(becomes, least)) return [];
    if (
      Array.isArray(now) &&
      Array.isArray(becomes) &&
      valuesEqual(least, []) &&
      becomes.every((one) => now.some((has) => valuesEqual(has, one)))
    )
      return [];
    return [
      {
        path: permission.path,
        line: `${changeLine({
          key: spelled(permission.path),
          ...(now === undefined ? {} : { before: renderValue(now) }),
          ...(becomes === undefined ? {} : { after: renderValue(becomes) }),
        })}${becomes === undefined ? (permission.unset ?? "") : ""}`,
      },
    ];
  });
}

export function loosenedByReset(config: Config): readonly ChangedEntry[] {
  return loosenedBy(PERMISSIONS, configDocument(config));
}

/**
 * What DevHub runs on while it has no file it can read: the defaults, with
 * every permission at its strictest value (`PERMISSIONS`).
 */
export function closedConfig(): Config {
  return interpretConfig({
    version: CONFIG_SCHEMA_VERSION,
    ...(closedEntry({}, [])?.value as Record<string, TomlValue>),
  });
}

/** The one exception to running on the defaults. */
export const permissionsClose = (): string =>
  `ただし、${CLOSED_TO}: ${closedPermissions()}`;

export function closedConfigSaid(ends = true): string {
  return `ファイルが直るまで、DevHub はデフォルトで動作します。${permissionsClose()}。${ends ? "ファイルを直して保存すると、すぐにそのファイルの設定で動作します。" : ""}`;
}

export const RUNS_ON_LAST_READ =
  "ファイルは書き換えません。DevHub は最後に読み込めた設定で動き続けます（この起動でまだ読み込めていなければデフォルト）。";
