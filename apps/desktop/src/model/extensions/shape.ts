/**
 * What JSON of an extension's looks like, declared: a shape says its value's
 * type and reads it, telling every problem with its path. The manifest
 * (`manifestShape.ts`) and the `hosts` table (`capabilities.ts`) are such
 * declarations; their types are `ShapeOf` them.
 *
 * It is not the settings' declaration (`configTables/declare.ts`), which
 * also knows a TOML file's keys, their reference and their rows, and refuses
 * a value where this one says all that is wrong with a file at once.
 */

import { Place } from "../place.js";
import { isRecord } from "../record.js";
import type { JsonObject, JsonValue } from "../jsonValue.js";
import { joined } from "../japaneseSpacing.js";

/** One reason a manifest is refused, at a JSON path (`parts.ui.node`). */
export interface ManifestProblem {
  readonly path: string;
  readonly message: string;
  /** The extension API it is written for, when that is not this DevHub's. */
  readonly api?: number;
}

/** What reading found wrong, in the order it was read. */
export class Findings {
  readonly problems: ManifestProblem[] = [];
  readonly #refused: Place[] = [];
  /** Keys that nothing reads any more (`retired`): no reason to refuse. */
  readonly unread: ManifestProblem[] = [];

  /** Whether something at `path` or under it was refused: what is left of it says nothing of what it lacks. */
  refused(path: Place): boolean {
    return this.#refused.some((one) => one.isIn(path));
  }

  refuse(path: Place, message: string, api?: number): void {
    this.#refused.push(path);
    this.problems.push({
      path: path.toString(),
      message,
      ...(api === undefined ? {} : { api }),
    });
  }
}

export interface Shape<T> {
  /**
   * `value` read; `undefined` when nothing of it could be. Where `found` was
   * told a problem, what is given lacks what was refused (`Partly`).
   */
  read(value: unknown, path: Place, found: Findings): T | undefined;
}

export type ShapeOf<S> = S extends Shape<infer T> ? T : never;

/** What was read of a `T` with problems in it: anything may be missing. */
export type Partly<T> = T extends readonly (infer E)[]
  ? readonly Partly<E>[]
  : T extends object
    ? { readonly [K in keyof T]?: Partly<T[K]> }
    : T;

// ---- values ------------------------------------------------------------------

/** Text, not empty; `why` it is refused though it is text, in whole sentences. */
export function text(
  why?: (text: string) => string | undefined,
): Shape<string> {
  return {
    read(value, path, found) {
      if (typeof value !== "string" || value === "") {
        found.refuse(path, "空でない文字列にしてください");
        return undefined;
      }
      const refused = why?.(value);
      if (refused === undefined) return value;
      found.refuse(path, refused);
      return undefined;
    },
  };
}

/** Why a value is refused: it is not `what` it is to be, or was in the list already. */
export const mustBe = (what: string): string => joined(what, "にしてください");
export const saidTwice = (value: string): string =>
  `"${value}" が重複しています`;

/** Text that `pattern` takes; `what` names it. */
export function textLike(pattern: RegExp, what: string): Shape<string> {
  return text((one) => (pattern.test(one) ? undefined : mustBe(what)));
}

/** Text of a type of its own: what `is` it, and why another text is not. */
export function textOf<T extends string>(
  is: (text: string) => text is T,
  why: (text: string) => string,
): Shape<T> {
  return {
    read(value, path, found) {
      const one = text().read(value, path, found);
      if (one === undefined || is(one)) return one;
      found.refuse(path, why(one));
      return undefined;
    },
  };
}

/** One of `words`; `what` says them in a sentence when they are more than two. */
export function oneOf<W extends string>(
  words: readonly W[],
  what: string = words.join(" か "),
): Shape<W> {
  return {
    read(value, path, found) {
      const word = words.find((one) => one === value);
      if (word === undefined) found.refuse(path, mustBe(what));
      return word;
    },
  };
}

export const flag: Shape<boolean> = {
  read(value, path, found) {
    if (typeof value === "boolean") return value;
    found.refuse(path, mustBe("true か false"));
    return undefined;
  },
};

/** A flag whose `false` is the same as leaving it out. */
export const mark: Shape<true> = {
  read: (value, path, found) => flag.read(value, path, found) || undefined,
};

/** An object of JSON, whose strings `why` may refuse. */
export function json(
  why: (text: string) => string | undefined,
): Shape<JsonObject> {
  const each = (
    value: unknown,
    path: Place,
    found: Findings,
  ): JsonValue | undefined => {
    if (Array.isArray(value))
      return value.flatMap(
        (one, index) => each(one, path.item(index), found) ?? [],
      );
    if (isRecord(value))
      return entries(value as Record<string, unknown>, path, found);
    if (typeof value === "string") {
      const refused = why(value);
      if (refused === undefined) return value;
      found.refuse(path, refused);
      return undefined;
    }
    // What `JSON.parse` gives, and nothing else, is what is read here.
    return value as JsonValue;
  };
  const entries = (
    value: Record<string, unknown>,
    path: Place,
    found: Findings,
  ): JsonObject => {
    const out: { [key: string]: JsonValue } = {};
    for (const [key, one] of Object.entries(value)) {
      const read = each(one, path.at(key), found);
      if (read !== undefined) out[key] = read;
    }
    return out;
  };
  return {
    read(value, path, found) {
      const object = objectAt(value, path, found);
      return object && entries(object, path, found);
    },
  };
}

// ---- lists -------------------------------------------------------------------

/** A list of texts, none twice. */
export function texts<T extends string>(one: Shape<T>): Shape<readonly T[]> {
  return {
    read(value, path, found) {
      if (!Array.isArray(value)) {
        found.refuse(path, "文字列のリストにしてください");
        return undefined;
      }
      const out: T[] = [];
      value.forEach((item, index) => {
        const at = path.item(index);
        const read = one.read(item, at, found);
        if (read === undefined) return;
        if (out.includes(read)) found.refuse(at, saidTwice(read));
        else out.push(read);
      });
      return out;
    },
  };
}

/** A list; `what` names one of it, for a value that is no list. */
export function listOf<T extends object>(
  what: string,
  one: Shape<T>,
): Shape<readonly T[]> {
  return {
    read(value, path, found) {
      if (!Array.isArray(value)) {
        found.refuse(path, joined(what, "のリストにしてください"));
        return undefined;
      }
      return value.map(
        (item, index) =>
          // One that is refused keeps its place, so that the next is named by
          // its own (`Partly`: with a problem, anything may be missing).
          one.read(item, path.item(index), found) ?? ({} as T),
      );
    },
  };
}

// ---- objects -----------------------------------------------------------------

function objectAt(
  value: unknown,
  path: Place,
  found: Findings,
): Record<string, unknown> | undefined {
  if (isRecord(value)) return value as Record<string, unknown>;
  found.refuse(path, "オブジェクトにしてください");
  return undefined;
}

/** A key that may be left out, and then is not there; `never`: why this object may not have it at all. */
export interface Optional<T> {
  readonly optional: Shape<T>;
  readonly never?: string;
}

/** A key that may be left out, and is then `absent`. */
export interface Defaulted<T> {
  readonly shape: Shape<T>;
  readonly absent: T;
}

/** A key DevHub no longer takes: refused, saying `gone`. */
export interface Gone {
  readonly gone: string;
}

/** A key nothing reads any more, which what is already published still has: it is said (`unread`), not refused. */
export interface Retired {
  readonly retired: true;
}

export const optional = <T>(shape: Shape<T>, never?: string): Optional<T> => ({
  optional: shape,
  ...(never === undefined ? {} : { never }),
});

export const or = <T>(shape: Shape<T>, absent: T): Defaulted<T> => ({
  shape,
  absent,
});

export const gone = (why: string): Gone => ({ gone: why });

export const retired: Retired = { retired: true };

/** A record's keys: a bare shape is one it must have. */
type Fields = Readonly<
  Record<
    string,
    Shape<unknown> | Optional<unknown> | Defaulted<unknown> | Gone | Retired
  >
>;

type RecordOf<F extends Fields> = {
  readonly [K in keyof F as F[K] extends Shape<unknown> | Defaulted<unknown>
    ? K
    : never]: F[K] extends Defaulted<infer T> ? T : ShapeOf<F[K]>;
} & {
  readonly [K in keyof F as F[K] extends Optional<unknown>
    ? K
    : never]?: F[K] extends Optional<infer T> ? T : never;
};

/** An object of these keys and no other. */
export function record<const F extends Fields>(
  fields: F,
): Shape<RecordOf<F>> & { readonly keys: readonly string[] } {
  const keys = Object.keys(fields).filter(
    (key) => !("gone" in fields[key]!) && !("retired" in fields[key]!),
  );
  return {
    keys,
    read(value, path, found) {
      const object = objectAt(value, path, found);
      if (object === undefined) return undefined;
      for (const key of Object.keys(object))
        if (!Object.hasOwn(fields, key))
          found.refuse(
            path.at(key),
            `ここに置けるキーではありません（置けるキー: ${keys.join(", ")}）`,
          );
      const out: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(fields)) {
        const at = path.at(key);
        const own = Object.hasOwn(object, key) ? object[key] : undefined;
        const put = (read: unknown): void => {
          if (read !== undefined) out[key] = read;
        };
        if ("read" in field) put(field.read(own, at, found));
        else if ("shape" in field)
          put(
            own === undefined ? field.absent : field.shape.read(own, at, found),
          );
        else if (own === undefined) continue;
        else if ("gone" in field) found.refuse(at, field.gone);
        else if ("retired" in field)
          found.unread.push({
            path: at.toString(),
            message:
              "もう読まれないキーです。使うのに支障はありません（拡張機能の作者がマニフェストから消せます）",
          });
        else if (field.never !== undefined) found.refuse(at, field.never);
        else put(field.optional.read(own, at, found));
      }
      return out as RecordOf<F>;
    },
  };
}

/** An object whose keys are names somebody gives; `why` one is refused, `spelled` how a path has it. */
export function byName<T>(
  one: Shape<T>,
  why: (name: string) => string | undefined,
  spelled: (name: string) => string = (name) => name,
): Shape<Readonly<Record<string, T>>> {
  return {
    read(value, path, found) {
      const object = objectAt(value, path, found);
      if (object === undefined) return undefined;
      const out: Record<string, T> = {};
      for (const [name, item] of Object.entries(object)) {
        const at = path.at(spelled(name));
        const refused = why(name);
        if (refused !== undefined) {
          found.refuse(at, refused);
          continue;
        }
        const read = one.read(item, at, found);
        if (read !== undefined) out[name] = read;
      }
      return out;
    },
  };
}

// ---- of a shape, another -----------------------------------------------------

/** `shape` with one rule more on its whole value: `why` it is refused. */
export function where<T>(
  shape: Shape<T>,
  why: (value: T) => string | undefined,
): Shape<T> {
  return {
    read(value, path, found) {
      const read = shape.read(value, path, found);
      const refused = read === undefined ? undefined : why(read);
      if (refused === undefined) return read;
      found.refuse(path, refused);
      return undefined;
    },
  };
}

/** What `shape` reads, made into what DevHub holds; `undefined` where it cannot be, which `make` says. */
export function made<T, U>(
  shape: Shape<T>,
  make: (read: Partly<T>, path: Place, found: Findings) => U | undefined,
): Shape<U> {
  return {
    read(value, path, found) {
      const read = shape.read(value, path, found);
      return read === undefined
        ? undefined
        : make(read as Partly<T>, path, found);
    },
  };
}
