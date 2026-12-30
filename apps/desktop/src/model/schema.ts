/**
 * The one schema language (`docs/keybindings.md`, "Schemas"): what a value is,
 * as run-time data, for a setting and for a command's argument or flag alike.
 */

import { ok, refused, type Result } from "./result.js";
import { Place } from "./place.js";
import { isOneOf } from "./oneOf.js";
import { numberTyped } from "./numberTyped.js";
import { named } from "./cutText.js";
import { isRecord } from "./record.js";
import { failureText } from "./failure.js";
import { joined } from "./japaneseSpacing.js";

const TRUE_OR_FALSE = "true か false";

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

export interface Property {
  readonly schema: Schema;
  readonly optional?: boolean;
}

/** From an `as const` declaration. */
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

export function isStructured(schema: Schema): boolean {
  return schema.type === "list" || schema.type === "object";
}

const quote = (word: string | boolean) => JSON.stringify(word);

const CANDIDATE_WORDS: Readonly<Record<CandidateSource, string>> = {
  file: "ファイルのパス",
  buffer: "バッファ名",
  workspace: "ワークスペース名",
  command: "コマンド名",
};

/**
 * A noun phrase that fits `X は …ではありません`, `--flag に…を指定してください`
 * and `<name: …>`.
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

function isNot(value: string, what: string): string {
  return joined(value, "は", what, "ではありません");
}

export type Checked = Result<
  unknown,
  { readonly reason: string; readonly path?: Place }
>;

export type NumberSchema = Extract<Schema, { type: "number" }>;

/** Why the schema does not admit `n`; "": `describeSchema` says it already. */
function checkNumber(schema: NumberSchema, n: number): string | undefined {
  if (!Number.isFinite(n)) return "有限の数ではありません";
  if (schema.integer === true && !Number.isInteger(n)) return "";
  if (schema.minimum !== undefined && n < schema.minimum)
    return `${String(schema.minimum)} 未満です`;
  if (schema.maximum !== undefined && n > schema.maximum)
    return `${String(schema.maximum)} を超えています`;
  return undefined;
}

/** `value` is from JSON, TOML or a command line. */
export function checkValue(
  schema: Schema,
  value: unknown,
  path = Place.of(""),
): Checked {
  const fail = (why: string): Checked =>
    refused({
      reason: `${isNot(shown(value), describeSchema(schema))}${why === "" ? "" : `: ${why}`}`,
      path,
    });
  switch (schema.type) {
    case "boolean":
      return typeof value === "boolean" ? ok(value) : fail("");
    case "number": {
      if (typeof value !== "number") return fail("");
      const why = checkNumber(schema, value);
      return why === undefined ? ok(value) : fail(why);
    }
    case "string":
      return typeof value === "string" ? ok(value) : fail("");
    case "words": {
      if (typeof value !== "string") return fail("");
      const strange = value
        .split(",")
        .find((word) => word !== "" && !schema.of.includes(word));
      return strange === undefined
        ? ok(value)
        : fail(`${quote(strange)} はありません`);
    }
    case "literal":
      return value === schema.value ? ok(value) : fail("");
    case "enum":
      return isOneOf(schema.values, value) ? ok(value) : fail("");
    case "list": {
      if (!Array.isArray(value)) return fail("");
      const out: unknown[] = [];
      for (const [index, item] of (value as unknown[]).entries()) {
        const one = checkValue(schema.of, item, path.item(index));
        if (one.kind === "refused") return one;
        out.push(one.value);
      }
      return ok(out);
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
        if (one.kind === "refused") return one;
        out[key] = one.value;
      }
      return ok(out);
    }
  }
}

/**
 * Whether `value` is of the schema's kind, whatever the schema says of it
 * beyond that: a number out of its bounds is, and so is a word that is not one
 * of an enumeration's.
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

export function shown(value: unknown): string {
  if (value === undefined) return "（値なし）";
  return named(JSON.stringify(value));
}

const AS_JSON = "JSON で書いてください";

/**
 * Text read as the schema says it is written: `4`, `true` and `[x]` are strings
 * for a string, and a list or an object is its JSON. What the text looks like
 * decides nothing.
 */
export function coerceWord(schema: Schema, word: string): Checked {
  switch (schema.type) {
    case "boolean":
      return word === "true" || word === "false"
        ? ok(word === "true")
        : refused({ reason: isNot(typed(word), TRUE_OR_FALSE) });
    case "number": {
      const n = numberTyped(word);
      const why = checkNumber(schema, n);
      return why === undefined
        ? ok(n)
        : refused({ reason: isNot(typed(word), describeSchema(schema)) });
    }
    case "string":
    case "words":
    case "literal":
      return checkValue(schema, word);
    case "enum":
      return checkValue(schema, enumValueOf(schema, word) ?? word);
    case "list":
    case "object":
      return coerceJson(schema, word);
  }
}

export function enumValueOf<V>(
  { values }: { readonly values: readonly V[] },
  word: string,
): V | undefined {
  return values.find((one) => String(one) === word);
}

/** As typed, shortened, an empty one visible. */
function typed(text: string): string {
  if (text === "") return '""';
  return named(text);
}

function coerceJson(schema: Schema, text: string): Checked {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return refused({
      reason: `${isNot(typed(text), describeSchema(schema))}。${AS_JSON}（JSON として読めません: ${failureText(error)}）`,
    });
  }
  const checked = checkValue(schema, value);
  if (checked.kind === "ok") return checked;
  // Another kind of value altogether, or what is wrong and where in it.
  if (typeof value !== "object" || value === null)
    return refused({ reason: `${checked.refusal.reason}。${AS_JSON}` });
  const at = String(checked.refusal.path ?? "");
  return at === ""
    ? checked
    : refused({ reason: `${at}: ${checked.refusal.reason}` });
}

/**
 * A quoted string of a line is only ever a string (or the literal or enum it
 * spells).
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
  return refused({
    reason: isStructured(schema)
      ? `${error}。引用符で囲まずに ${AS_JSON}`
      : error,
  });
}

/** For completion. */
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
