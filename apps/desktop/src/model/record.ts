import { byCodeUnit } from "./nameOrder.js";

/** Whether a value is a plain object: neither null nor an array. Its fields are not read yet. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The plain object a value is; undefined: it is not one. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

/** Whether a value is a list of strings and nothing else. */
export function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((one) => typeof one === "string");
}

/** A list as it is; of what is no list, none. */
export function listIn<T>(
  value: T,
): [Extract<T, readonly unknown[]>] extends [never]
  ? readonly unknown[]
  : Extract<T, readonly unknown[]>;
export function listIn(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The strings of a list, what else is in it left out; of what is no list, none. */
export function stringsIn(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}

/** The plain objects of a list, what else is in it left out; of what is no list, none. */
export function recordsIn(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

/** For `JSON.stringify`: each object with its keys in order, so what it says does not hang on how it was made. */
export function keysInOrder(_key: string, value: unknown): unknown {
  return isRecord(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => byCodeUnit(a, b)),
      )
    : value;
}
