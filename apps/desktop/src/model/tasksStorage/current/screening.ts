/** What a stored escalation and a stored trouble both say of where they come from (`Reported`), read back. */

import { reportActorWritten, type Reported } from "../../screening.js";
import { isRecord } from "../../record.js";
import { type AgentId, readId } from "../../ids.js";

export function reportedFrom(
  value: Readonly<Record<string, unknown>>,
): Pick<Reported, "raisedBy" | "screening"> {
  const { screening } = value;
  const raisedBy = readId<AgentId>(value["raisedBy"]);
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
