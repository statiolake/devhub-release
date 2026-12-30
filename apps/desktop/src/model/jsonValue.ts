import { cutTo, QUOTED_CHARS } from "./cutText.js";
import { isRecord } from "./record.js";
import type { Json } from "../../../../packages/extension-api/devhub.js";

/** A JSON value: what a message, a file or a manifest may hold. */
export type JsonValue = Json;

/** Its fields are not read yet. */
export type JsonObject = { readonly [key: string]: JsonValue };

export function isJsonObject(value: unknown): value is JsonObject {
  return isRecord(value);
}

/** A cycle or a function is what `String` makes of it. */
export function jsonOrString(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Undefined: `text` is not JSON (whose `null` is `null`). */
export function jsonIn(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function textOrJson(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Field for field, in the same order. */
export function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** Any value as a refusal of it quotes it: the start of its text. */
export function valueShown(value: unknown): string {
  return cutTo(jsonOrString(value), QUOTED_CHARS);
}
