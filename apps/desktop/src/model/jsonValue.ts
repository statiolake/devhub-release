import { cutTo } from "./cutText.js";
import { isRecord } from "./record.js";
import type { Json } from "../../../../packages/extension-api/devhub.js";

/** A JSON value: what a message, a file or a manifest may hold. */
export type JsonValue = Json;

/** A JSON object, its fields not read yet. */
export type JsonObject = { readonly [key: string]: JsonValue };

/** `isRecord` of what was parsed as JSON: its fields are JSON too. */
export function isJsonObject(value: unknown): value is JsonObject {
  return isRecord(value);
}

/** Any value as text: its JSON, else (a cycle, a function) what `String` makes of it. */
export function jsonOrString(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** What `text` says as JSON; undefined: it is not JSON (whose `null` is `null`). */
export function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** A value as it is written: text as it is, anything else as its JSON. */
export function textOrJson(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Whether two values are written the same: field for field, in the same order. */
export function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Whether `value` is a whole number, `least` at least. */
export function isWhole(value: unknown, least: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= least;
}

/** `value` when it is a number that can be reckoned with; undefined for anything else. */
export function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** Any value as a refusal of it quotes it: the start of its text. */
export function valueShown(value: unknown): string {
  return cutTo(jsonOrString(value), 200);
}
