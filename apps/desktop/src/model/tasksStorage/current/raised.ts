/** A stored reference to an escalation or a trouble (`model/raised.ts`) read back. */

import { isRecord } from "../../escalationChecks.js";
import { isNumbered } from "../../orchestrationIds.js";
import { raised, type Raised } from "../../raised.js";

/** A stored reference; undefined when it does not read. */
export function raisedFrom(value: unknown): Raised | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, id } = value;
  return (kind === "escalation" || kind === "trouble") && isNumbered(id)
    ? raised(kind, id)
    : undefined;
}
