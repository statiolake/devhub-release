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
