/**
 * The one schema language (`docs/keybindings.md` "Schemas"): what a
 * value is, as run-time data, for a setting and for a command's argument or
 * flag alike. A schema checks a value (`checkValue`), says what it expects
 * (`describeSchema`), and gives the reading side its static type
 * (`ValueOf`, from one `as const` declaration).
 *
 * It has: `boolean`; `number` (optionally `integer`, with bounds);
 * `string` (optionally completed from a set the context knows); `literal`
 * (one string); `enum` (one of some strings); `list` of one schema; `object`
 * with declared keys, each optional or not. Each may carry a description
 * and a default.
 *
 * It deliberately has no unions beyond `literal` and `enum`, no patterns or
 * formats, no maps with free keys, no references between schemas, no
 * defaults computed from other values, and no constraint between two
 * values: those are the command's or the setting's own check. Pure.
 */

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
  | (Common & { readonly type: "literal"; readonly value: string })
  | (Common & {
      readonly type: "enum";
      readonly values: readonly string[];
      readonly default?: string;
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
        : S extends { readonly type: "string" }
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

const quote = (s: string) => JSON.stringify(s);

/** A printable ASCII character: English, a number, a quote, a brace. */
const ASCII = /^[!-~]$/u;
/** Full-width punctuation, which takes no space on either side. */
const PUNCTUATION = "（）「」、。";

/** Two parts joined, with a space only between English (or a number) and Japanese. */
function glue(a: string, b: string): string {
  const x = a.at(-1);
  const y = b.at(0);
  if (x === undefined || y === undefined) return a + b;
  if (/\s/u.test(x) || /\s/u.test(y)) return a + b;
  if (PUNCTUATION.includes(x) || PUNCTUATION.includes(y)) return a + b;
  return ASCII.test(x) === ASCII.test(y) ? a + b : `${a} ${b}`;
}

/**
 * The parts of a Japanese sentence that embeds English (a value, a key, a
 * flag), spaced as the UI glossary says: `"x" は 1 以上の整数ではありません`.
 */
export function sentence(...parts: readonly string[]): string {
  return parts.reduce(glue, "");
}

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
      return "true か false";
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
    case "literal":
      return quote(schema.value);
    case "enum":
      return schema.values.length === 1
        ? quote(schema.values[0])
        : `${schema.values.map(quote).join("、")} のいずれか`;
    case "list":
      return sentence(describeSchema(schema.of), "のリスト");
    case "object":
      return `オブジェクト { ${Object.entries(schema.keys)
        .map(([key, p]) => `${key}${p.optional === true ? "?" : ""}`)
        .join(", ")} }`;
  }
}

/** `value は what ではありません`, spaced. */
function isNot(value: string, what: string): string {
  return sentence(value, "は", what, "ではありません");
}

export type Checked =
  | { readonly value: unknown }
  | { readonly error: string; readonly path?: string };

/** A number the schema admits, or why not. */
function checkNumber(
  schema: Extract<Schema, { type: "number" }>,
  n: number,
): string | undefined {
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
 * the value itself, or what is wrong and where in it (`.key`, `[2]`).
 */
export function checkValue(schema: Schema, value: unknown, path = ""): Checked {
  const fail = (why: string): Checked => ({
    error: `${isNot(shown(value), describeSchema(schema))}${why === "" ? "" : `: ${why}`}`,
    ...(path === "" ? {} : { path }),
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
    case "literal":
      return value === schema.value ? { value } : fail("");
    case "enum":
      return typeof value === "string" && schema.values.includes(value)
        ? { value }
        : fail("");
    case "list": {
      if (!Array.isArray(value)) return fail("");
      const out: unknown[] = [];
      for (const [index, item] of (value as unknown[]).entries()) {
        const one = checkValue(schema.of, item, `${path}[${String(index)}]`);
        if ("error" in one) return one;
        out.push(one.value);
      }
      return { value: out };
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value))
        return fail("");
      const record = value as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(record))
        if (!(key in schema.keys))
          return fail(
            `キー ${quote(key)} はありません（あるのは ${Object.keys(schema.keys).map(quote).join(", ")}）`,
          );
      for (const [key, property] of Object.entries(schema.keys)) {
        if (!(key in record)) {
          if (property.optional === true) continue;
          return fail(`${quote(key)} がありません`);
        }
        const one = checkValue(property.schema, record[key], `${path}.${key}`);
        if ("error" in one) return one;
        out[key] = one.value;
      }
      return { value: out };
    }
  }
}

/** A value as a message quotes it. */
export function shown(value: unknown): string {
  if (value === undefined) return "（値なし）";
  const text = JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/**
 * An untyped word of a command line read as the schema: `4` is a number
 * for a number, `true` a boolean for a boolean, any word a string for a
 * string or the literal or enum it spells. A list or an object is never a
 * word (it is written as JSON).
 */
export function coerceWord(schema: Schema, word: string): Checked {
  switch (schema.type) {
    case "boolean":
      return word === "true" || word === "false"
        ? { value: word === "true" }
        : { error: isNot(word, "true か false") };
    case "number": {
      const n = word.trim() === "" ? Number.NaN : Number(word);
      const why = checkNumber(schema, n);
      return why === undefined
        ? { value: n }
        : { error: isNot(word, describeSchema(schema)) };
    }
    case "string":
    case "literal":
    case "enum":
      return checkValue(schema, word);
    case "list":
    case "object":
      return {
        error: `${isNot(word, describeSchema(schema))}（JSON で書いてください）`,
      };
  }
}

/** A quoted string read as the schema: only ever a string (or the literal or enum it spells). */
export function coerceString(schema: Schema, text: string): Checked {
  return schema.type === "string" ||
    schema.type === "literal" ||
    schema.type === "enum"
    ? checkValue(schema, text)
    : { error: isNot(`文字列 ${quote(text)}`, describeSchema(schema)) };
}

/** A JSON value read as the schema: only a list or an object takes one. */
export function coerceJson(schema: Schema, value: unknown): Checked {
  if (!isStructured(schema))
    return {
      error: sentence(
        shown(value),
        "は JSON です。",
        describeSchema(schema),
        "は JSON では書きません",
      ),
    };
  const checked = checkValue(schema, value);
  return "error" in checked && checked.path !== undefined
    ? { error: `${checked.path.replace(/^\./u, "")}: ${checked.error}` }
    : checked;
}

/** The words a schema can be, for completion: a literal's, an enum's, a boolean's. */
export function schemaWords(schema: Schema): readonly string[] {
  switch (schema.type) {
    case "literal":
      return [schema.value];
    case "enum":
      return schema.values;
    case "boolean":
      return ["true", "false"];
    default:
      return [];
  }
}
