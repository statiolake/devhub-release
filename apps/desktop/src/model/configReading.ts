/**
 * A document of `settings.toml` read entry by entry: the settings from every
 * entry DevHub can use, and each it cannot, with why.
 */

import {
  interpretConfig,
  parseConfigText,
  configDocument,
  type Config,
} from "./config.js";
import {
  ConfigError,
  type ConfigDiagnostic,
  type ValidationCode,
} from "./configError.js";
import {
  type Permission,
  loosenedBy,
  closedEntry,
  closedPermissions,
} from "./configPermissions.js";
import { maskConfig } from "./configSecrets.js";
import {
  diagnosticReason,
  diagnosticText,
  wholeEntryText,
} from "./diagnosticReason.js";
import { declaredAt } from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { failureText } from "./failure.js";
import {
  isSecretVariableName,
  maskPlaintext,
  PLAINTEXT_KEPT,
} from "./profileSecrets.js";
import { itemAt } from "./keptEntries.js";
import { refusedKeysIn, refusal, byKind } from "./retiredKeys.js";
import { contentLines } from "./settingsDiff.js";
import { isTable, renderValue, type TomlValue } from "./tomlValue.js";
import { samePath, spelled, type TomlPath, type TomlStep } from "./tomlPath.js";

/**
 * What a document says, read entry by entry: the settings from every entry
 * DevHub can use, and each entry it cannot, with its key and why.
 */
interface ConfigReading {
  readonly config: Config;
  readonly problems: readonly ConfigDiagnostic[];
}

/** What is not used of a document for one problem of it. */
export interface LeftOut {
  readonly problem: ConfigDiagnostic;
  /** Where in the document it is. */
  readonly places: readonly TomlPath[];
  /** Where what goes with it is, when the person has it deleted (`ConfigDiagnostic.deletes`). */
  readonly deletes: readonly TomlPath[];
  /** The permissions at their least for it. */
  readonly closes: readonly Permission[];
}

/**
 * The entries a whole-file diagnostic is about: none. These are not one
 * entry's fault, so no entry left out makes the file readable (a schema
 * version this build does not know is refused rather than half-understood).
 */
const WHOLE_FILE_CODES: ReadonlySet<ValidationCode> = new Set([
  "io",
  "state_unavailable",
  "invalid_utf8",
  "parse",
  "unsupported_version",
]);

/**
 * `path` as far as `document` has it: one to a key it does not have (a
 * required one that is missing) ends at the table that should have held it.
 */
function heldOf(document: unknown, path: TomlPath): TomlPath {
  let node = document;
  const end = path.findIndex((step) => {
    const there =
      typeof step === "number"
        ? Array.isArray(node) && step < node.length
        : isTable(node) && Object.hasOwn(node, step);
    if (there) node = (node as Record<TomlStep, unknown>)[step];
    return !there;
  });
  return end === -1 ? path : path.slice(0, end);
}

/**
 * The entry a problem at `segments` costs: an element of an array of tables
 * (a profile, a workspace source, a key binding) whole, since such an entry
 * half-read is not the one the person wrote; a list of values whole, for the
 * same reason; a key of a table itself.
 */
function entryOf(document: unknown, segments: TomlPath): TomlPath {
  let node = document;
  for (let at = 0; at < segments.length; at += 1) {
    const step = segments[at] as TomlStep;
    if (typeof step === "number")
      return isTable((node as unknown[])[step])
        ? segments.slice(0, at + 1)
        : segments.slice(0, at);
    node = (node as Record<string, unknown>)[step];
  }
  return segments;
}

/**
 * Read `document` entry by entry: the settings from every entry that
 * `interpretConfig` takes, each one it does not left out and said, with its
 * key (in the file's own numbering) and why. The rest still applies: a
 * misspelt key, a value of the wrong kind or a profile that does not make
 * sense costs that entry, never the file. Only a problem that is no entry's
 * (`WHOLE_FILE_CODES`, or one at the document's root) throws, as before.
 *
 * One mechanism for every key: the strict reading is asked again without
 * the entry it refused, until it takes what is left. Each round takes an
 * entry out, so it ends.
 *
 * An entry left out reads as its default, with one exception: an entry
 * that opens something (`PERMISSIONS`: a permission, something in one, a
 * table that holds some) is read as the least it can mean (`closedEntry`),
 * not as a file without it, and its problem says so. A file that does not
 * read at all is the same rule at the root (`closedConfig`), which is its
 * reader's to run on.
 */
export function readConfig(document: Record<string, unknown>): ConfigReading {
  const { config, leftOut } = readEntries(structuredClone(document));
  if (leftOut.length === 0) return { config, problems: [] };
  const stated = configDocument(maskConfig(config));
  return {
    config,
    problems: leftOut.map((one) => leftOutSaid(one, document, stated)),
  };
}

/** The problem of `leftOut` with what deleting it does, and the value in force in its place: `stated`, the settings `document` gives. */
function leftOutSaid(
  { problem, places, deletes, closes }: LeftOut,
  document: Record<string, unknown>,
  stated: Record<string, TomlValue>,
): ConfigDiagnostic {
  const goes = deletes.flatMap((path) => {
    const value = itemAt(document, path);
    return holdsMore(value, path)
      ? contentLines(spelled(path), withoutPlaintext(value))
      : [];
  });
  const place = places[places.length - 1] ?? [];
  const now =
    deletes.length === 1 && goes.length === 0
      ? itemAt(stated, place)
      : undefined;
  const loosens = loosenedBy(closes, stated);
  return {
    ...problem,
    ...(goes.length === 0 ? {} : { goes }),
    ...(loosens.length === 0
      ? {}
      : { loosens: loosens.map(({ line }) => line) }),
    ...(isSetting(now) ? { now: renderValue(now) } : {}),
  };
}

/** Whether `value` is what one key is set to: there, and one value or a list of values. */
export function isSetting(value: unknown): value is TomlValue {
  return (
    value !== undefined &&
    !isTable(value) &&
    !(
      Array.isArray(value) &&
      value.some((one) => isTable(one) || Array.isArray(one))
    )
  );
}

/**
 * Whether `value`, which DevHub cannot read at `path`, is more than
 * one value of that key, so that the person loses what they wrote with it: a
 * table or a list with something in it, but for a list of values where the key
 * takes one.
 */
export function holdsMore(value: unknown, path: TomlPath): boolean {
  if (isTable(value)) return Object.keys(value).length > 0;
  if (!Array.isArray(value) || value.length === 0) return false;
  return !isSetting(value) || !takesValues(path);
}

/** Whether the key at `path` takes a list of values: not one DevHub does not know. */
function takesValues(path: TomlPath): boolean {
  const declared = declaredAt(SETTINGS_FILE, path);
  return (
    declared !== undefined &&
    "schema" in declared &&
    declared.schema.type === "list" &&
    declared.schema.of.type !== "object"
  );
}

/** `value` of the file as a page may be sent it: no key given in plain text (`maskPlaintext`), wherever it is. */
function withoutPlaintext(value: unknown): TomlValue {
  if (Array.isArray(value)) {
    const items = value.map(withoutPlaintext);
    return items.every((one) => typeof one === "string")
      ? // The arguments of a program, or its variables as `NAME=value`.
        maskPlaintext({}, items).args.map((one) => {
          const [, name] = /^(\w+)=./su.exec(one) ?? [];
          return name !== undefined && isSecretVariableName(name)
            ? `${name}=${PLAINTEXT_KEPT}`
            : one;
        })
      : items;
  }
  if (!isTable(value)) return value as TomlValue;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      item !== "" && isSecretVariableName(key)
        ? PLAINTEXT_KEPT
        : withoutPlaintext(item),
    ]),
  );
}

/**
 * `readConfig`, on `rest` itself: what is left of it is the part of the
 * document DevHub uses, an entry that was closed at what it was closed to.
 */
export function readEntries(rest: Record<string, unknown>): {
  readonly config: Config;
  readonly leftOut: readonly LeftOut[];
} {
  // Each array's elements' places in the file, once one is taken out.
  const places = new WeakMap<unknown[], number[]>();
  const leftOut: LeftOut[] = [];
  /** The keys an entry was closed at (`closedEntry`), each once. */
  const closedAt: TomlPath[] = [];
  /** `segments` of `rest` as the file numbers them. */
  const inFile = (segments: TomlPath): TomlPath => {
    let node: unknown = rest;
    return segments.map((step) => {
      const at =
        typeof step === "number"
          ? (places.get(node as unknown[])?.[step] ?? step)
          : step;
      node = (node as Record<TomlStep, unknown>)[step];
      return at;
    });
  };
  const holderOf = (segments: TomlPath): unknown =>
    itemAt(rest, segments.slice(0, -1));
  const takeEntryOut = (segments: TomlPath): void => {
    const holder = holderOf(segments);
    const last = segments[segments.length - 1] as TomlStep;
    if (Array.isArray(holder) && typeof last === "number") {
      const order = places.get(holder) ?? holder.map((_, index) => index);
      order.splice(last, 1);
      places.set(holder, order);
      holder.splice(last, 1);
    } else delete (holder as Record<string, unknown>)[last as string];
  };
  for (;;) {
    let error: ConfigError;
    try {
      return { config: interpretConfig(rest), leftOut };
    } catch (caught) {
      if (!(caught instanceof ConfigError)) throw caught;
      error = caught;
    }
    const { diagnostic } = error;
    if (diagnostic.code === "retired_key") {
      // Every retired key at once, each kind said once. Only the key: it does
      // nothing now, so what holds it (a profile) is as the person meant
      // without it. A key is never an array's element, so taking one out
      // moves no other.
      const found = refusedKeysIn(rest);
      if (found.length === 0) throw error;
      for (const ones of byKind(found)) {
        const keys = ones.map(({ segments }) => inFile(segments));
        leftOut.push({
          problem: {
            ...refusal(ones).diagnostic,
            path: keys[0],
            deletes: keys,
          },
          places: keys,
          deletes: keys,
          closes: [],
        });
        for (const { segments } of ones) takeEntryOut(segments);
      }
      continue;
    }
    if (WHOLE_FILE_CODES.has(diagnostic.code) || diagnostic.path === undefined)
      throw error;
    const held = heldOf(rest, diagnostic.path);
    const entry = entryOf(rest, held);
    if (entry.length === 0) throw error;
    // In the file's numbering: an element taken out before does not move
    // what is said of a later one.
    const path = [...inFile(held), ...diagnostic.path.slice(held.length)];
    // A key left out that its table cannot do without (a profile's `kind`,
    // an extension's `version`) comes back as missing: one problem still,
    // the first, which now costs the table.
    const earlier = leftOut.findIndex(
      ({ problem }) =>
        problem.path !== undefined &&
        samePath(problem.path, path) &&
        problem.code !== "retired_key",
    );
    const said = leftOut[earlier];
    const first = said?.problem ?? diagnostic;
    const closed = closedEntry(rest, entry);
    const taken = closed?.at ?? entry;
    const place = inFile(taken);
    const deletes =
      first.code === "unknown_key" && held.length === diagnostic.path.length
        ? [path]
        : // Not an entry of a list, nor a table for something wrong in it,
          // which holds more than that.
          place.every((step) => typeof step === "string") &&
            (closed !== undefined ||
              samePath(place, path) ||
              !isTable(itemAt(rest, taken)))
          ? [place]
          : [];
    const one: LeftOut = {
      problem: {
        ...first,
        path,
        // Of one that is closed nothing is said to be left out: what is in
        // force is in the sentence.
        ...(closed === undefined
          ? samePath(place, path)
            ? {}
            : { entry: place }
          : { hint: `${diagnosticReason(first)}${closed.said}` }),
        deletes: deletes.length === 0 ? undefined : deletes,
      },
      places: [...(said?.places ?? []), place],
      deletes,
      closes: closed?.permissions ?? [],
    };
    if (said === undefined) leftOut.push(one);
    else leftOut[earlier] = one;
    if (closed === undefined) {
      takeEntryOut(entry);
      continue;
    }
    // Put there once. The strict reading refusing what was put is a wrong
    // line of `PERMISSIONS`, which is the file not read, never a loop.
    if (closedAt.some((at) => samePath(at, closed.at))) throw error;
    closedAt.push(closed.at);
    (holderOf(closed.at) as Record<TomlStep, unknown>)[
      closed.at[closed.at.length - 1] as TomlStep
    ] = closed.value;
  }
}

/*
 * `devhub --tell settings check`: a settings file, loaded through this parser,
 * and what it says about it. The safety net for an agent that has just edited
 * `settings.toml` (the `/devhub-config` skill). Here, because this module is
 * the file's one parser (`runningSettings.guard.test.ts`).
 */

interface SettingsCheck {
  /** The file loads whole: DevHub would adopt every entry of it. */
  readonly ok: boolean;
  /**
   * Why the file would not be read at all, when it would not, and where. DevHub then keeps the settings it runs on.
   */
  readonly problem?: string;
  /**
   * The entries DevHub would leave out, each with its key and why; the
   * rest of the file it would adopt.
   */
  readonly leftOut?: readonly string[];
}

export function checkSettingsText(text: string): SettingsCheck {
  let reading: ConfigReading;
  try {
    reading = readConfig(parseConfigText(text));
  } catch (error) {
    return {
      ok: false,
      problem:
        error instanceof ConfigError
          ? checkLine(error.diagnostic)
          : failureText(error),
    };
  }
  return reading.problems.length === 0
    ? { ok: true }
    : { ok: false, leftOut: reading.problems.map(checkLine) };
}

/** A diagnostic as the check prints it: where, why, what is left out for it, and its code. */
function checkLine(diagnostic: ConfigDiagnostic): string {
  return `${diagnosticText(diagnostic)}${wholeEntryText(diagnostic)}（${diagnostic.code}）`;
}

/** The check as the command prints it. */
export function settingsCheckMessage(
  file: string,
  check: SettingsCheck,
): string {
  if (check.ok) return `${file}: OK。DevHub はこのまま読み込めます。`;
  if (check.leftOut !== undefined)
    return `${file}: 次の項目は読み込めないため使いません。ほかの設定はそのまま読み込みます:\n${check.leftOut.map((one) => `- ${one}`).join("\n")}`;
  return `${file}: 読み込めません: ${check.problem ?? "理由不明"}\nDevHub は最後に読み込めた設定で動き続けます（この起動でまだ読み込めていなければデフォルト。ただし、許可にあたる設定はデフォルトではなく、いちばん厳しい値: ${closedPermissions()}）。ファイルは書き換えません。`;
}
