/**
 * Where the settings name a secret, and where they hold one in plain text:
 * neither is resolved here, and the second never leaves main.
 */

import type { Config } from "./config.js";
import {
  KEY_HOLDERS,
  valuePlaces,
  secretPlaces,
  withValueAt,
  type ValuePlace,
} from "./configTables/places.js";
import {
  maskPlaintext,
  PLAINTEXT_KEPT,
  plaintextSecrets,
  SECRET_ARGUMENT_FLAGS,
  unmaskPlaintext,
} from "./profileSecrets.js";
import type { SecretUse } from "./secretUse.js";
import { spelled, type TomlPath } from "./tomlPath.js";

/**
 * Every place the settings name a secret, in the order of the file's
 * sections: the reference, the settings path (`claude.api_keys[0]`) and what
 * the value is for there (`secretUse.ts`), as the key's declaration says it
 * (`SettingFields.secret`). It resolves nothing.
 */
export function secretUsesOf(config: Config): {
  readonly ref: string;
  readonly path: string;
  readonly use: SecretUse;
}[] {
  return secretPlaces(config).flatMap(
    ({ value: ref, path, entry, setting }) => {
      const use = setting.secret?.({
        ref,
        path,
        said: (key) => {
          const text = entry?.[key];
          return typeof text === "string" ? text : undefined;
        },
      });
      return use === undefined ? [] : [{ ref, path: spelled(path), use }];
    },
  );
}

/**
 * Every secret reference the settings name, each with the settings paths
 * that name it: the list of `devhub --tell secrets refs`.
 */
export function secretReferencesOf(
  config: Config,
): { readonly ref: string; readonly paths: readonly string[] }[] {
  const found = new Map<string, string[]>();
  for (const { ref, path } of secretUsesOf(config))
    found.set(ref, [...(found.get(ref) ?? []), path]);
  return [...found].map(([ref, paths]) => ({ ref, paths }));
}

/** A program's words, as the rules of a key in plain text read them. */
export interface ProgramWords {
  readonly env: Readonly<Record<string, string>>;
  readonly args: readonly string[];
}

/** A place that may hold a key in plain text (`SettingFields.mayHoldKey`), as `ProgramWords`, and `ProgramWords` as its value. */
interface KeyHolder {
  readonly place: ValuePlace;
  readonly words: ProgramWords;
  valueOf(words: ProgramWords): unknown;
}

function keyHolders(config: Config): readonly KeyHolder[] {
  return KEY_HOLDERS.flatMap(({ at, holds }) =>
    valuePlaces(config, at).map(
      (place): KeyHolder =>
        holds === "variables"
          ? {
              place,
              words: { env: place.value as ProgramWords["env"], args: [] },
              valueOf: ({ env }) => env,
            }
          : {
              place,
              words: { env: {}, args: place.value as ProgramWords["args"] },
              valueOf: ({ args }) => args,
            },
    ),
  );
}

/** What `config` has at each place that may hold a key, by what the place is known by in another version of it. */
function heldIn(config: Config | undefined): ReadonlyMap<string, ProgramWords> {
  return new Map(
    // Of two entries of one `id`, the first.
    (config === undefined ? [] : [...keyHolders(config)].reverse()).map(
      ({ place, words }) => [place.known, words],
    ),
  );
}

/** `config` with `of` made of each place that may hold a key. */
function withHolders(
  config: Config,
  of: (holder: KeyHolder) => ProgramWords,
): Config {
  return keyHolders(config).reduce(
    (all, holder) =>
      withValueAt(all, holder.place.path, holder.valueOf(of(holder))),
    config,
  );
}

interface PlaintextAdded {
  readonly code: "plaintext_secret" | "plaintext_mark_in_file";
  readonly path: TomlPath;
}

/**
 * What a save of `config` would add of a key in plain text to what the file
 * says now (`written`): the path of the first such variable or list of
 * arguments, or none. A variable is kept when the file has it with the same
 * value; a key argument when the file has the same flag with the same value.
 * A mark the Settings window was sent in place of a key (`PLAINTEXT_KEPT`)
 * that is still there was not given back to a key of the file
 * (`unmaskConfig`), so it is refused under any name.
 */
export function plaintextAdded(
  config: Config,
  written: Config | undefined,
): PlaintextAdded | undefined {
  const had = heldIn(written);
  for (const { place, words } of keyHolders(config)) {
    const added = addedAt(words, had.get(place.known));
    if (added !== undefined)
      return { code: added.code, path: [...place.path, ...added.path] };
  }
  return undefined;
}

/** `plaintextAdded` of one place, the path in it. */
function addedAt(
  { env, args }: ProgramWords,
  before: ProgramWords = { env: {}, args: [] },
): PlaintextAdded | undefined {
  // The file itself giving the mark as a value: no save can tell it from
  // the mark the window was sent, so none is made until the file says
  // something else there.
  for (const [name, value] of Object.entries(before.env)) {
    if (value === PLAINTEXT_KEPT)
      return { code: "plaintext_mark_in_file", path: [name] };
  }
  if (before.args.some(isMark))
    return { code: "plaintext_mark_in_file", path: [] };
  // A mark still here had no key of the file to come back to.
  for (const [name, value] of Object.entries(env)) {
    if (value === PLAINTEXT_KEPT)
      return { code: "plaintext_secret", path: [name] };
  }
  if (args.some(isMark)) return { code: "plaintext_secret", path: [] };
  const now = plaintextSecrets({ env: Object.entries(env), args });
  const had = plaintextSecrets({
    env: Object.entries(before.env),
    args: before.args,
  });
  const variable = now.variables.find(
    (name) => !had.variables.includes(name) || before.env[name] !== env[name],
  );
  if (variable !== undefined)
    return { code: "plaintext_secret", path: [variable] };
  const keyed = (each: (typeof had.arguments)[number]) =>
    `${each.flag}\0${each.value ?? ""}`;
  const kept = had.arguments.map(keyed);
  for (const each of now.arguments) {
    const at = kept.indexOf(keyed(each));
    if (at === -1) return { code: "plaintext_secret", path: [] };
    kept.splice(at, 1);
  }
  return undefined;
}

/** An argument that is the mark, alone or as a key flag's joined value. */
function isMark(argument: string): boolean {
  return (
    argument === PLAINTEXT_KEPT ||
    SECRET_ARGUMENT_FLAGS.some(
      (flag) => argument === `${flag}=${PLAINTEXT_KEPT}`,
    )
  );
}

/**
 * Every place the Settings window was sent `PLAINTEXT_KEPT` for a key of the
 * file (`maskConfig`), given its value back from what the file says now
 * (`written`). What has nothing to come back to stays the mark, which the
 * save refuses (`plaintextAdded`).
 */
export function unmaskConfig(config: Config, written: Config): Config {
  const before = heldIn(written);
  return withHolders(config, ({ place, words }) =>
    unmaskPlaintext(words.env, words.args, before.get(place.known)),
  );
}

/** `config` as the Settings window is sent it: no key of the file in plain text (`maskPlaintext`). */
export function maskConfig(config: Config): Config {
  return withHolders(config, ({ words }) =>
    maskPlaintext(words.env, words.args),
  );
}
