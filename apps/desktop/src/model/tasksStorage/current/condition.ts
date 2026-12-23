/** A stored condition (`model/condition.ts`) read back. */

import { type Condition, isConditionKind } from "../../condition.js";
import { isRecord } from "../../escalationChecks.js";

/** A stored condition; undefined when it does not read. */
export function conditionFrom(value: unknown): Condition | undefined {
  if (!isRecord(value)) return undefined;
  const { subject, kind, marks } = value;
  return typeof subject === "string" &&
    typeof kind === "string" &&
    isConditionKind(kind) &&
    typeof marks === "string"
    ? { subject, kind, marks }
    : undefined;
}
