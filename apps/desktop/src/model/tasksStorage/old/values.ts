/** Loose JSON looked into: what the conversions of older forms read by. */

import { isRecord } from "../../escalationChecks.js";

/** A record of a stored file, in whatever form it was written. */
export type Stored = Record<string, unknown>;

/**
 * `value` with each record of its list `key` through `turned` (undefined:
 * taken out). No such list, and what is no record in it, stay as they are.
 */
export function eachOf(
  value: Stored,
  key: string,
  turned: (one: Stored) => Stored | undefined,
): Stored {
  const all = value[key];
  return Array.isArray(all)
    ? {
        ...value,
        [key]: all.flatMap((one: unknown) => {
          const kept = isRecord(one) ? turned(one) : one;
          return kept === undefined ? [] : [kept];
        }),
      }
    : value;
}

export const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

export const list = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

/** `acme/app#12` of an Issue's or pull request's URL, lower-cased. */
export function itemRef(url: string): string | undefined {
  const match =
    /^https?:\/\/[^/]+\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/iu.exec(
      url.trim(),
    );
  return match === null ? undefined : `${match[1]!}#${match[2]!}`.toLowerCase();
}
