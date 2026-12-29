/** What an Agent is told of numbers, held against what reads them. */

import { describe, expect, it } from "vitest";
import { devhubLinksIn, parseDevhubLink } from "./devhubLink.js";
import { NUMBER_NOTATION } from "./numberNotation.js";
import { escalationId, taskId } from "./orchestrationIds.js";
import { typedEscalationId, typedTaskId } from "./tellArguments.js";

describe("NUMBER_NOTATION", () => {
  it("gives links that read as what it says they are", () => {
    const links = devhubLinksIn(NUMBER_NOTATION);
    expect(links).toEqual(["devhub:task/12", "devhub:escalation/34"]);
    for (const link of links) expect(parseDevhubLink(link).ok).toBe(true);
  });

  it("gives the CLI numbers it takes, marked or not", () => {
    for (const typed of ["12", "%12"])
      expect(typedTaskId(typed)).toBe(taskId(12));
    for (const typed of ["34", "!34"])
      expect(typedEscalationId(typed)).toBe(escalationId(34));
  });
});
