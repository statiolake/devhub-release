/** A stored reason, and a task's failed acts (`model/failedAct.ts`), read back. */

import { linkId } from "../../github.js";
import { isRecord } from "../../record.js";
import { type FailedAct, isTaskAct } from "../../failedAct.js";
import type { Reason } from "../../refusal.js";

/** A reason read back from where it was kept; undefined when it does not read. */
export function reasonFrom(value: unknown): Reason | undefined {
  if (!isRecord(value)) return undefined;
  const { message, shown } = value as Record<string, unknown>;
  return typeof message === "string" && typeof shown === "string"
    ? { message, shown }
    : undefined;
}

/**
 * A task's failed acts read back; one that does not read is dropped: it is
 * tried afresh.
 */
export function failedActsFrom(value: unknown): {
  failedActs?: readonly FailedAct[];
} {
  if (!Array.isArray(value)) return {};
  const failedActs = value.flatMap((one: unknown): FailedAct[] => {
    if (!isRecord(one)) return [];
    const { act, reason, tries, since, at, next, card } = one as Record<
      string,
      unknown
    >;
    const read = reasonFrom(reason);
    if (
      !isTaskAct(act) ||
      read === undefined ||
      typeof tries !== "number" ||
      typeof since !== "number" ||
      typeof at !== "number" ||
      typeof next !== "number" ||
      !(card === undefined || typeof card === "string")
    )
      return [];
    return [
      {
        act,
        reason: read,
        tries,
        since,
        at,
        next,
        ...(card === undefined ? {} : { card: linkId(card) }),
      },
    ];
  });
  return failedActs.length === 0 ? {} : { failedActs };
}
