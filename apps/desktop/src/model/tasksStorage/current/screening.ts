/** What a stored escalation and a stored trouble both say of where they come from (`Reported`), read back. */

import { reportActorWritten } from "../../screening.js";
import { isRecord } from "../../record.js";
import { agentIdWritten } from "../../ids.js";
import type { Reported } from "../../screening.js";

/** Who raised it and the leader's check of it, each left out where it does not read. */
export function reportedFrom(
  value: Readonly<Record<string, unknown>>,
): Pick<Reported, "raisedBy" | "screening"> {
  const { screening } = value;
  const raisedBy = agentIdWritten(value["raisedBy"]);
  const released = isRecord(screening) ? screening["released"] : undefined;
  const releasedBy = isRecord(released)
    ? reportActorWritten(released["by"])
    : undefined;
  return {
    ...(raisedBy === undefined ? {} : { raisedBy }),
    ...(isRecord(screening)
      ? {
          screening:
            isRecord(released) &&
            typeof released["at"] === "number" &&
            releasedBy !== undefined &&
            typeof released["reason"] === "string"
              ? {
                  released: {
                    at: released["at"],
                    by: releasedBy,
                    reason: released["reason"],
                  },
                }
              : {},
        }
      : {}),
  };
}
