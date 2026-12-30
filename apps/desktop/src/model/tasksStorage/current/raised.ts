/** A stored reference to an escalation or a trouble (`model/raised.ts`) read back. */

import { isRecord } from "../../record.js";
import { type EscalationId, readId, type TroubleId } from "../../ids.js";
import type { Raised } from "../../raised.js";

export function raisedFrom(value: unknown): Raised | undefined {
  if (!isRecord(value)) return undefined;
  const { kind } = value;
  if (kind === "escalation") {
    const id = readId<EscalationId>(value["id"]);
    return id === undefined ? undefined : { kind, id };
  }
  if (kind === "trouble") {
    const id = readId<TroubleId>(value["id"]);
    return id === undefined ? undefined : { kind, id };
  }
  return undefined;
}
