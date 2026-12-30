import { isRecord } from "./record.js";

/** A document that could not be parsed, or a value with no TOML spelling. */
export class TomlSyntaxError extends Error {
  constructor(
    message: string,
    readonly line?: number,
    readonly column?: number,
  ) {
    super(message);
    this.name = "TomlSyntaxError";
  }
}

export type TomlValue =
  | string
  | number
  | boolean
  | readonly TomlValue[]
  | { readonly [key: string]: TomlValue };

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

export function renderKey(key: string): string {
  return BARE_KEY.test(key) ? key : renderString(key);
}

function renderString(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")
    // Everything else below the printable range has no literal spelling, so a
    // basic string must escape it. The rule this suppresses exists to catch a
    // control character typed in by accident; here they are the subject.
    .replace(
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,
      (character) =>
        `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  return `"${escaped}"`;
}

function renderNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new TomlSyntaxError("a non-finite number has no TOML spelling");
  }
  return String(value);
}

/** `key` given `value`, as a line or a table's own braces hold it. */
export const renderPair = (key: string, value: TomlValue): string =>
  `${renderKey(key)} = ${renderValue(value)}`;

/** One value, inline. Arrays and tables stay on one line, as the file had them. */
export function renderValue(value: TomlValue): string {
  if (typeof value === "string") return renderString(value);
  if (typeof value === "number") return renderNumber(value);
  if (typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value.length === 0
      ? "[]"
      : `[ ${value.map((item) => renderValue(item as TomlValue)).join(", ")} ]`;
  }
  const entries = Object.entries(value as Record<string, TomlValue>);
  return entries.length === 0
    ? "{}"
    : `{ ${entries.map(([key, item]) => renderPair(key, item)).join(", ")} }`;
}

export type TomlTable = Record<string, TomlValue>;

export function isTable(value: unknown): value is TomlTable {
  return isRecord(value) && !(value instanceof Date);
}

export function isTableList(
  value: unknown,
): value is readonly Record<string, TomlValue>[] {
  return Array.isArray(value) && value.length > 0 && value.every(isTable);
}

/** Whether two values are the same; a table's keys have no order. */
export function valuesEqual(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => valuesEqual(item, right[index]))
    );
  }
  if (isTable(left) && isTable(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every((key) => valuesEqual(left[key], right[key]))
    );
  }
  if (left instanceof Date && right instanceof Date)
    return Object.is(left.getTime(), right.getTime());
  return left === right || Object.is(left, right);
}
