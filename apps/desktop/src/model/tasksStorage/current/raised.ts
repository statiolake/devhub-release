/** A stored reference to an escalation or a trouble (`model/raised.ts`) read back. */

import { isRecord } from "../../record.js";
import { isNumbered } from "../../orchestrationIds.js";
import { isRaisedKind, raised, type Raised } from "../../raised.js";

/** A stored reference; undefined when it does not read. */
export function raisedFrom(value: unknown): Raised | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, id } = value;
  return isRaisedKind(kind) && isNumbered(id) ? raised(kind, id) : undefined;
}
