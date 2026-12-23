/**
 * A value that crossed IPC, with every part equal to the last one's given
 * back as the last one's object.
 *
 * A snapshot arrives as a new tree each time (structured clone), so a row
 * memoised on its Workspace or Agent would draw again on every snapshot
 * even when nothing about it moved — 2.5–3 times a second while an Agent
 * streams (`docs/decisions/processes.md`, record 4). `shareStructure` keeps the
 * last tree's object wherever the new one is equal, so "unchanged" is
 * `===` and `React.memo` can see it.
 *
 * - Plain objects and arrays are compared by content; anything else (a
 *   class instance, a function) is taken as new unless it is the same one.
 * - An array of objects with string `id`s is matched by id, so a row that
 *   moved keeps its object; any other array is matched by index.
 * - A part that changed is a new object whose unchanged parts are still
 *   the old ones; the whole is the old object exactly when nothing changed.
 */

import { useState } from "react";

function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function idOf(value: unknown): string | undefined {
  if (!isPlain(value)) return undefined;
  const id = value["id"];
  return typeof id === "string" ? id : undefined;
}

function shareArray(previous: readonly unknown[], next: readonly unknown[]) {
  const byId = new Map<string, unknown>();
  let keyed = previous.length > 0 && next.length > 0;
  for (const one of previous) {
    const id = idOf(one);
    if (id === undefined || byId.has(id)) {
      keyed = false;
      break;
    }
    byId.set(id, one);
  }
  if (keyed && next.some((one) => idOf(one) === undefined)) keyed = false;
  let same = previous.length === next.length;
  const out = next.map((one, index) => {
    const before = keyed ? byId.get(idOf(one) as string) : previous[index];
    const shared = shareStructure(before, one);
    if (shared !== previous[index]) same = false;
    return shared;
  });
  return same ? previous : out;
}

/** `next`, with every part equal to `previous`'s part taken from `previous`. */
export function shareStructure<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (Array.isArray(next)) {
    return (Array.isArray(previous) ? shareArray(previous, next) : next) as T;
  }
  if (!isPlain(next) || !isPlain(previous)) return next;
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(previous).length;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    const before = previous[key];
    const shared = shareStructure(before, next[key]);
    if (shared !== before || !(key in previous)) same = false;
    out[key] = shared;
  }
  return (same ? previous : out) as T;
}

/** `value`, shared with what this hook gave last (`shareStructure`). */
export function useSharedStructure<T>(value: T): T {
  const [held, setHeld] = useState({ input: value, shared: value });
  if (held.input === value) return held.shared;
  // Derived state, set while drawing: React draws again at once with it.
  const shared = shareStructure(held.shared, value);
  setHeld({ input: value, shared });
  return shared;
}
