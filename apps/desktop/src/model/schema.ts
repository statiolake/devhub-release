/**
 * The one schema language (`docs/keybindings.md` "Schemas"): what a
 * value is, as run-time data, for a setting and for a command's argument or
 * flag alike. A schema checks a value (`checkValue`), says what it expects
 * (`describeSchema`), and gives the reading side its static type
 * (`ValueOf`, from one `as const` declaration).
 *
 * It has: `boolean`; `number` (optionally `integer`, with bounds);
 * `string` (optionally completed from a set the context knows); `words`
 * (some of a set of words in one string, with commas between: Vim's lists
 * of flags); `literal`
 * (one string); `enum` (one of some words, `true` and `false` among them
 * when it takes them); `list` of one schema; `object`
 * with declared keys, each optional or not. Each may carry a description
 * and a default.
 *
 * It deliberately has no unions beyond `literal` and `enum`, no patterns or
 * formats, no maps with free keys, no references between schemas, no
 * defaults computed from other values, and no constraint between two
 * values: those are the command's or the setting's own check. Pure.
 */

import { Place } from "./place.js";
import { isOneOf } from "./oneOf.js";
import { numberTyped } from "./numberTyped.js";
import { named } from "./cutText.js";
import { isRecord } from "./record.js";
import { failureText } from "./failure.js";
import { joined } from "./japaneseSpacing.js";

const TRUE_OR_FALSE = "true か false";

/** The sets only the context knows, a string completes from. */
export type CandidateSource = "file" | "buffer" | "workspace" | "command";

interface Common {
  readonly description?: string;
}

export type Schema =
  | (Common & { readonly type: "boolean"; readonly default?: boolean })
  | (Common & {
      readonly type: "number";
      readonly integer?: boolean;
      readonly minimum?: number;
      readonly maximum?: number;
      readonly default?: number;
    })
  | (Common & {
      readonly type: "string";
      readonly candidates?: CandidateSource;
      readonly default?: string;
    })
  | (Common & {
      readonly type: "words";
      readonly of: readonly string[];
      readonly default?: string;
    })
  | (Common & { readonly type: "literal"; readonly value: string })
  | (Common & {
      readonly type: "enum";
      readonly values: readonly (string | boolean)[];
      readonly default?: string | boolean;
    })
  | (Common & {
      readonly type: "list";
      readonly of: Schema;
      readonly default?: readonly unknown[];
    })
  | (Common & {
      readonly type: "object";
      readonly keys: Readonly<Record<string, Property>>;
      readonly default?: Readonly<Record<string, unknown>>;
    });

/** A key of an object schema. */
export interface Property {
  readonly schema: Schema;
  readonly optional?: boolean;
}

/** The value a schema admits, as a static type (from an `as const` declaration). */
export type ValueOf<S> = S extends { readonly type: "boolean" }
  ? boolean
  : S extends { readonly type: "number" }
    ? number
    : S extends { readonly type: "literal"; readonly value: infer V }
      ? V
      : S extends {
            readonly type: "enum";
            readonly values: readonly (infer V)[];
          }
        ? V
        : S extends { readonly type: "string" | "words" }
          ? string
          : S extends { readonly type: "list"; readonly of: infer O }
            ? readonly ValueOf<O>[]
            : S extends {
                  readonly type: "object";
                  readonly keys: infer K;
                }
              ? {
                  readonly [P in keyof K as K[P] extends {
                    readonly optional: true;
                  }
                    ? never
                    : P]: K[P] extends { readonly schema: infer T }
                    ? ValueOf<T>
                    : never;
                } & {
                  readonly [P in keyof K as K[P] extends {
                    readonly optional: true;
                  }
                    ? P
                    : never]?: K[P] extends { readonly schema: infer T }
                    ? ValueOf<T>
                    : never;
                }
              : never;

/** Whether a value of the schema is written as JSON (a list or an object). */
export function isStructured(schema: Schema): boolean {
  return schema.type === "list" || schema.type === "object";
}

const quote = (word: string | boolean) => JSON.stringify(word);

/** What a string completes from, as its value is named. */
const CANDIDATE_WORDS: Readonly<Record<CandidateSource, string>> = {
  file: "ファイルのパス",
  buffer: "バッファ名",
  workspace: "ワークスペース名",
  command: "コマンド名",
};

/**
 * What the schema expects, as a message says it: a noun phrase that fits
 * `X は …ではありません`, `--flag に…を指定してください` and `<name: …>`.
 */
export function describeSchema(schema: Schema): string {
  switch (schema.type) {
    case "boolean":
      return TRUE_OR_FALSE;
    case "number": {
      const what = schema.integer === true ? "整数" : "数値";
      const { minimum: lo, maximum: hi } = schema;
      if (lo !== undefined && hi !== undefined)
        return `${String(lo)} から ${String(hi)} までの${what}`;
      if (lo !== undefined) return `${String(lo)} 以上の${what}`;
      if (hi !== undefined) return `${String(hi)} 以下の${what}`;
      return what;
    }
    case "string":
      return schema.candidates === undefined
        ? "文字列"
        : CANDIDATE_WORDS[schema.candidates];
    case "words":
      return `${schema.of.map(quote).join("、")} のカンマ区切り`;
    case "literal":
      return quote(schema.value);
    case "enum":
      return schema.values.length === 1
        ? quote(schema.values[0])
        : `${schema.values.map(quote).join("、")} のいずれか`;
    case "list":
      return joined(describeSchema(schema.of), "のリスト");
    case "object":
      return `オブジェクト { ${Object.entries(schema.keys)
        .map(([key, p]) => `${key}${p.optional === true ? "?" : ""}`)
        .join(", ")} }`;
  }
}

/** `value は what ではありません`, spaced. */
function isNot(value: string, what: string): string {
  return joined(value, "は", what, "ではありません");
}

export type Checked =
  | { readonly value: unknown }
  | { readonly error: string; readonly path?: Place };

/** What a number is held to. */
export type NumberSchema = Extract<Schema, { type: "number" }>;

/** A number the schema admits, or why not. */
function checkNumber(schema: NumberSchema, n: number): string | undefined {
  if (!Number.isFinite(n)) return "有限の数ではありません";
  // What `describeSchema` says already.
  if (schema.integer === true && !Number.isInteger(n)) return "";
  if (schema.minimum !== undefined && n < schema.minimum)
    return `${String(schema.minimum)} 未満です`;
  if (schema.maximum !== undefined && n > schema.maximum)
    return `${String(schema.maximum)} を超えています`;
  return undefined;
}

/**
 * A value (from JSON, TOML or a command line) checked against the schema:
 * the value itself, or what is wrong and where in it (`Place`).
 */
export function checkValue(
  schema: Schema,
  value: unknown,
  path = Place.of(""),
): Checked {
  const fail = (why: string): Checked => ({
    error: `${isNot(shown(value), describeSchema(schema))}${why === "" ? "" : `: ${why}`}`,
    path,
  });
  switch (schema.type) {
    case "boolean":
      return typeof value === "boolean" ? { value } : fail("");
    case "number": {
      if (typeof value !== "number") return fail("");
      const why = checkNumber(schema, value);
      return why === undefined ? { value } : fail(why);
    }
    case "string":
      return typeof value === "string" ? { value } : fail("");
    case "words": {
      if (typeof value !== "string") return fail("");
      const strange = value
        .split(",")
        .find((word) => word !== "" && !schema.of.includes(word));
      return strange === undefined
        ? { value }
        : fail(`${quote(strange)} はありません`);
    }
    case "literal":
      return value === schema.value ? { value } : fail("");
    case "enum":
      return isOneOf(schema.values, value) ? { value } : fail("");
    case "list": {
      if (!Array.isArray(value)) return fail("");
      const out: unknown[] = [];
      for (const [index, item] of (value as unknown[]).entries()) {
        const one = checkValue(schema.of, item, path.item(index));
        if ("error" in one) return one;
        out.push(one.value);
      }
      return { value: out };
    }
    case "object": {
      if (!isRecord(value)) return fail("");
      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(record))
        if (!Object.hasOwn(schema.keys, key))
          return fail(
            `キー ${quote(key)} はありません（あるのは ${Object.keys(schema.keys).map(quote).join(", ")}）`,
          );
      for (const [key, property] of Object.entries(schema.keys)) {
        if (!Object.hasOwn(record, key)) {
          if (property.optional === true) continue;
          return fail(`${quote(key)} がありません`);
        }
        const one = checkValue(property.schema, record[key], path.at(key));
        if ("error" in one) return one;
        out[key] = one.value;
      }
      return { value: out };
    }
  }
}

/**
 * Whether `value` is of the schema's kind, whatever the schema says of it
 * beyond that: a number out of its bounds is, and so is a word that is not
 * one of an enumeration's, but a string is not a number.
 */
export function isOfKind(schema: Schema, value: unknown): boolean {
  switch (schema.type) {
    case "boolean":
    case "number":
    case "string":
      return typeof value === schema.type;
    case "words":
    case "literal":
      return typeof value === "string";
    case "enum":
      return schema.values.some((one) => typeof one === typeof value);
    case "list":
      return (
        Array.isArray(value) && value.every((one) => isOfKind(schema.of, one))
      );
    case "object":
      return isRecord(value);
  }
}

/** A value as a message quotes it. */
export function shown(value: unknown): string {
  if (value === undefined) return "（値なし）";
  return named(JSON.stringify(value));
}

/** How a value of a list or an object is written, as a refusal says it. */
const AS_JSON = "JSON で書いてください";

/**
 * A value given as text (a word of a command line, an argument), read as
 * the schema says it is written: `4` is a number for a number, `true` a
 * boolean for a boolean, any text a string for a string (`4`, `true` and
 * `[x]` too) or the literal or enum it spells, and a list or an object is
 * its JSON. What the text looks like decides nothing.
 */
export function coerceWord(schema: Schema, word: string): Checked {
  switch (schema.type) {
    case "boolean":
      return word === "true" || word === "false"
        ? { value: word === "true" }
        : { error: isNot(typed(word), TRUE_OR_FALSE) };
    case "number": {
      const n = numberTyped(word);
      const why = checkNumber(schema, n);
      return why === undefined
        ? { value: n }
        : { error: isNot(typed(word), describeSchema(schema)) };
    }
    case "string":
    case "words":
    case "literal":
      return checkValue(schema, word);
    case "enum":
      return checkValue(
        schema,
        schema.values.find((one) => String(one) === word) ?? word,
      );
    case "list":
    case "object":
      return coerceJson(schema, word);
  }
}

/** Text as a message says it: as typed, shortened, an empty one visible. */
function typed(text: string): string {
  if (text === "") return '""';
  return named(text);
}

/** The JSON of a list or an object, read and checked. */
function coerceJson(schema: Schema, text: string): Checked {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return {
      error: `${isNot(typed(text), describeSchema(schema))}。${AS_JSON}（JSON として読めません: ${failureText(error)}）`,
    };
  }
  const checked = checkValue(schema, value);
  if (!("error" in checked)) return checked;
  // Another kind of value altogether, or what is wrong and where in it.
  if (typeof value !== "object" || value === null)
    return { error: `${checked.error}。${AS_JSON}` };
  const at = String(checked.path ?? "");
  return at === "" ? checked : { error: `${at}: ${checked.error}` };
}

/**
 * A quoted string of a line read as the schema: only ever a string (or the
 * literal or enum it spells).
 */
export function coerceString(schema: Schema, text: string): Checked {
  if (
    schema.type === "string" ||
    schema.type === "words" ||
    schema.type === "literal" ||
    schema.type === "enum"
  )
    return checkValue(schema, text);
  const error = isNot(`文字列 ${quote(text)}`, describeSchema(schema));
  return {
    error: isStructured(schema)
      ? `${error}。引用符で囲まずに ${AS_JSON}`
      : error,
  };
}

/** The words a schema can be, for completion: a literal's, an enum's, a boolean's. */
export function schemaWords(schema: Schema): readonly string[] {
  switch (schema.type) {
    case "literal":
      return [schema.value];
    case "enum":
      return schema.values.map(String);
    case "boolean":
      return ["true", "false"];
    default:
      return [];
  }
}
