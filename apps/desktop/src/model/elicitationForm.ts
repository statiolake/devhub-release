/**
 * The form of an MCP elicitation: what a server asks the person to fill in
 * before it goes on.
 *
 * MCP restricts an elicitation's `requestedSchema` to a flat object of
 * primitive properties, so a field is one of the four of `FormInput`. A schema
 * with no properties is a plain confirmation: a form of no fields, accepted
 * with nothing in it.
 */

import { ok, refused, type Result } from "./result.js";
import { textLength } from "./textLimits.js";
import type { JsonValue, JsonObject } from "./jsonValue.js";

export interface FormField {
  /** The property's name: the key its value is sent under. */
  readonly key: string;
  /** The schema's title, else the key. */
  readonly label: string;
  readonly description: string | undefined;
  readonly required: boolean;
  readonly input: FormInput;
}

export const TEXT_FORMATS = ["email", "uri", "date", "date-time"] as const;

export type FormInput =
  | {
      readonly kind: "text";
      readonly format: (typeof TEXT_FORMATS)[number] | undefined;
      readonly minLength: number | undefined;
      readonly maxLength: number | undefined;
      readonly default: string | undefined;
    }
  | {
      readonly kind: "number";
      readonly integer: boolean;
      readonly minimum: number | undefined;
      readonly maximum: number | undefined;
      readonly default: number | undefined;
    }
  | { readonly kind: "boolean"; readonly default: boolean | undefined }
  | {
      readonly kind: "choice";
      readonly multiple: boolean;
      readonly options: readonly FormOption[];
      readonly minItems: number | undefined;
      readonly maxItems: number | undefined;
      readonly default: readonly string[];
    };

export interface FormOption {
  readonly value: string;
  readonly label: string;
}

/**
 * What the card's controls hold, by field key: a text or number field's
 * words, a yes/no as `"true"` or `"false"`, a single choice's value (`""`
 * for none), a multiple choice's values.
 */
export type FormValues = Readonly<Record<string, string | readonly string[]>>;

export function initialValues(fields: readonly FormField[]): FormValues {
  const values: Record<string, string | readonly string[]> = {};
  for (const { key, input } of fields) {
    switch (input.kind) {
      case "text":
        values[key] = input.default ?? "";
        break;
      case "number":
        values[key] = input.default === undefined ? "" : String(input.default);
        break;
      case "boolean":
        values[key] = String(input.default ?? false);
        break;
      case "choice":
        values[key] = input.multiple ? input.default : (input.default[0] ?? "");
        break;
    }
  }
  return values;
}

/**
 * The one reading of the controls' values, for the card, which says what is
 * wrong before it sends, and for the adapter, which builds the reply.
 * `problems` is by field key, empty when it can be sent. A field left empty is
 * left out of the content.
 *
 * A value no control of the field could hold (a word for a yes/no, a choice not
 * offered) is not the person's mistake but the caller's, and throws.
 */
export function formContent(
  fields: readonly FormField[],
  values: FormValues,
): {
  readonly content: JsonObject;
  readonly problems: Readonly<Record<string, string>>;
} {
  const content: Record<string, JsonValue> = {};
  const problems: Record<string, string> = {};
  for (const field of fields) {
    const read = readField(field, values[field.key]);
    if (read.kind === "refused") problems[field.key] = read.refusal;
    else if (read.value !== undefined) content[field.key] = read.value;
  }
  return { content, problems };
}

type Read = Result<JsonValue | undefined>;

const nothingIn = (field: FormField): Read =>
  field.required ? refused("必須") : ok(undefined);

function readField(
  field: FormField,
  raw: string | readonly string[] | undefined,
): Read {
  const { input } = field;
  if (input.kind === "choice" && input.multiple) {
    if (!Array.isArray(raw))
      throw new Error(
        `field ${field.key} takes a list of choices, got ${JSON.stringify(raw)}`,
      );
    const chosen = raw as readonly string[];
    for (const value of chosen) offered(field, input.options, value);
    if (chosen.length === 0) return nothingIn(field);
    if (input.minItems !== undefined && chosen.length < input.minItems)
      return refused(`${input.minItems} 個以上選択`);
    if (input.maxItems !== undefined && chosen.length > input.maxItems)
      return refused(`${input.maxItems} 個以下で選択`);
    return ok([...chosen]);
  }
  if (typeof raw !== "string")
    throw new Error(
      `field ${field.key} takes one value, got ${JSON.stringify(raw)}`,
    );
  if (input.kind === "boolean") {
    if (raw !== "true" && raw !== "false")
      throw new Error(
        `field ${field.key} is a yes/no, got ${JSON.stringify(raw)}`,
      );
    return ok(raw === "true");
  }
  const text = input.kind === "text" ? raw : raw.trim();
  if (text === "") return nothingIn(field);
  switch (input.kind) {
    case "text":
      if (input.minLength !== undefined && textLength(text) < input.minLength)
        return refused(`${input.minLength} 文字以上`);
      if (input.maxLength !== undefined && textLength(text) > input.maxLength)
        return refused(`${input.maxLength} 文字以内`);
      return ok(text);
    case "number": {
      const number = Number(text);
      if (!Number.isFinite(number)) return refused("数値ではありません");
      if (input.integer && !Number.isInteger(number))
        return refused("整数を入力");
      if (input.minimum !== undefined && number < input.minimum)
        return refused(`${input.minimum} 以上`);
      if (input.maximum !== undefined && number > input.maximum)
        return refused(`${input.maximum} 以下`);
      return ok(number);
    }
    case "choice":
      offered(field, input.options, text);
      return ok(text);
  }
}

function offered(
  field: FormField,
  options: readonly FormOption[],
  value: string,
): void {
  if (!options.some((option) => option.value === value))
    throw new Error(
      `field ${field.key} offers no choice ${JSON.stringify(value)}`,
    );
}
