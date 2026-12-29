/**
 * The keys of `settings.toml` DevHub refuses by name: which of a document
 * they are, and what is said of them. A retired value of a key that is
 * still there is `retiredWords.ts`'s.
 */

import { ConfigError } from "./configError.js";
import { RETIRED_ACTION_KEYS } from "./configTables/agentActions.js";
import {
  retiredKeysOf,
  type RefusedKey,
  ANY_NAME,
  shownSteps,
} from "./configTables/declare.js";
import { SETTINGS_FILE } from "./configTables/index.js";
import { RETIRED_KEYBINDINGS } from "./configTables/keybindings.js";
import { RETIRED_WORDS } from "./retiredWords.js";
import { isTable } from "./tomlValue.js";
import { spelled, type TomlPath } from "./tomlPath.js";

/**
 * Keys a past DevHub read and this one does not, by their path (a `*`
 * segment stands for any one key): refused by name, never ignored, since a
 * moved key would silently stop doing what it did, and a removed one has
 * nothing to be ignored into. Each is where its table is declared.
 */
export const REFUSED_KEYS: Readonly<Record<string, RefusedKey>> = {
  ...retiredKeysOf(SETTINGS_FILE),
  ...RETIRED_ACTION_KEYS,
  ...RETIRED_KEYBINDINGS,
};

/** `path` is `pattern`'s, a `*` segment any one key. */
function keyMatches(pattern: string, path: TomlPath): boolean {
  const wanted = pattern.split(".");
  return (
    wanted.length === path.length &&
    wanted.every(
      (one, index) => one === ANY_NAME || one === String(path[index]),
    )
  );
}

/** A key `REFUSED_KEYS` names, where it is in the document. */
interface RefusedFound {
  readonly pattern: string;
  readonly segments: TomlPath;
  /** It is a table (`[…]`), not a value. */
  readonly table: boolean;
}

/**
 * Every key of `document` that `REFUSED_KEYS` names, matched on the parts
 * of its path as read (so a name with a dot in it is one part), in the
 * document's order. What is under a refused key is not looked into.
 */
export function refusedKeysIn(
  document: Record<string, unknown>,
): RefusedFound[] {
  const found: RefusedFound[] = [];
  const patterns = Object.keys(REFUSED_KEYS);
  const visit = (value: unknown, segments: TomlPath): void => {
    if (Array.isArray(value)) {
      value.forEach((one, index) => visit(one, [...segments, index]));
      return;
    }
    if (!isTable(value)) return;
    for (const [key, inner] of Object.entries(value)) {
      const path = [...segments, key];
      const pattern = patterns.find((one) => keyMatches(one, path));
      if (pattern === undefined) visit(inner, path);
      else found.push({ pattern, segments: path, table: isTable(inner) });
    }
  };
  visit(document, []);
  return found;
}

/** What `refused` says, the key's parts given for a `moved` function. */
function refusedText(refused: RefusedKey, path: readonly string[]): string {
  if ("removed" in refused) return refused.removed;
  return typeof refused.moved === "string"
    ? refused.moved
    : refused.moved(path);
}

/**
 * What is said of the refused keys, in Japanese: for each kind, its keys
 * once, then why they went (or where), then what to do, a sentence each.
 */
export function retiredKeysSentences(
  kinds: readonly {
    readonly keys: readonly string[];
    readonly refused: RefusedKey;
    readonly path: readonly string[];
  }[],
): string {
  return kinds
    .map(({ keys, refused, path }) => {
      const these = keys.length === 1 ? "このキー" : "これらのキー";
      const named = keys.join("、");
      return "removed" in refused
        ? `${named} は使われなくなりました。${refusedText(refused, path)}${these}は削除してください。`
        : `${named} の内容は別の場所に移りました。${refusedText(refused, path)}今も使う値はそちらに書き移し、${these}は削除してください。`;
    })
    .join("");
}

function refusedKey(pattern: string) {
  const refused = REFUSED_KEYS[pattern];
  if (refused === undefined) throw new Error(`${pattern} is not refused`);
  return refused;
}

/** What is said of `pattern` of `REFUSED_KEYS` alone, quoted as code, a `*` read `<name>`. */
export function retiredKeySentences(pattern: string): string {
  const refused = refusedKey(pattern);
  const path = shownSteps(pattern.split("."));
  return retiredKeysSentences([
    { keys: [`\`${path.join(".")}\``], refused, path },
  ]);
}

/** Everything `settings.toml` once took and is refused by name, a line each: the keys, then the words. */
export function retiredLines(): readonly string[] {
  return [
    ...Object.keys(REFUSED_KEYS).map(retiredKeySentences),
    ...Object.entries(RETIRED_WORDS["orchestrator.events"]).map(
      ([type, instead]) =>
        `\`orchestrator.events\` のパターン \`${type}\`: ${instead}`,
    ),
    ...Object.entries(RETIRED_WORDS)
      .filter(([place]) => place.startsWith("workflow "))
      .flatMap(([, words]) => Object.values<string>(words))
      .map(
        (said) =>
          `\`orchestrator.github.workflows\` の状態の ${said}これを書いた状態は、直すまで使われません。`,
      ),
  ];
}

/**
 * The refusal of the keys `REFUSED_KEYS` names, all of them at once, so one
 * edit of the file clears them: `retired_key` at the first, and every one
 * said in its kind's sentences (`retiredKeysSentences`).
 */
export function refusal(found: readonly RefusedFound[]): ConfigError {
  const [first] = found;
  if (first === undefined) throw new Error("no key was refused");
  const named = (one: RefusedFound): string =>
    one.table ? `[${spelled(one.segments)}]` : spelled(one.segments);
  return new ConfigError({
    code: "retired_key",
    path: first.segments,
    hint: retiredKeysSentences(
      byKind(found).map((ones) => {
        const [{ pattern, segments } = first] = ones;
        const refused = refusedKey(pattern);
        return { keys: ones.map(named), refused, path: segments.map(String) };
      }),
    ),
  });
}

/** `found`, those of one line of `REFUSED_KEYS` together. */
export function byKind(
  found: readonly RefusedFound[],
): readonly RefusedFound[][] {
  const kinds = new Map<string, RefusedFound[]>();
  for (const one of found)
    kinds.set(one.pattern, [...(kinds.get(one.pattern) ?? []), one]);
  return [...kinds.values()];
}
