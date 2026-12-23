/** What a stored escalation and a stored trouble both say of where they come from (`Reported`), read back. */

import { agentIdWritten } from "../../ids.js";
import { isRecord } from "../../escalationChecks.js";
import type { RaisedBy, Reported } from "../../screening.js";

/** A stored origin; undefined when it is not one. */
export function originFrom(value: unknown): RaisedBy | undefined {
  return value === "member" || value === "leader" || value === "devhub"
    ? value
    : undefined;
}

/** Who raised it and the leader's check of it, each left out where it does not read. */
export function reportedFrom(
  value: Readonly<Record<string, unknown>>,
): Pick<Reported, "raisedBy" | "screening"> {
  const { screening } = value;
  const raisedBy = agentIdWritten(value["raisedBy"]);
  const released = isRecord(screening) ? screening["released"] : undefined;
  return {
    ...(raisedBy === undefined ? {} : { raisedBy }),
    ...(isRecord(screening)
      ? {
          screening:
            isRecord(released) &&
            typeof released["at"] === "number" &&
            typeof released["by"] === "string" &&
            typeof released["reason"] === "string"
              ? {
                  released: {
                    at: released["at"],
                    by: released["by"],
                    reason: released["reason"],
                  },
                }
              : {},
        }
      : {}),
  };
}
