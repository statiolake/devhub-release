import { anAgentId, aWorkspaceId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import { machineOfHost, THIS_MACHINE } from "./machineId.js";
import { originValue, parsePaneOrigin } from "./paneOrigin.js";

describe("a pane's origin", () => {
  it("is read as it was written, an Agent's and a terminal's", () => {
    for (const origin of [
      {
        machine: THIS_MACHINE,
        workspaceId: aWorkspaceId("w1"),
        agentId: anAgentId("a1"),
      },
      {
        machine: machineOfHost("box"),
        workspaceId: aWorkspaceId("w1"),
        agentId: undefined,
      },
    ])
      expect(parsePaneOrigin(originValue(origin))).toEqual(origin);
    expect(
      originValue({
        machine: THIS_MACHINE,
        workspaceId: aWorkspaceId("w1"),
        agentId: undefined,
      }),
    ).toBe("local\tw1\tnone");
  });

  it("says nothing when it is not the three fields DevHub writes", () => {
    for (const value of [
      undefined,
      "",
      "garbage",
      "local\tw1",
      "no machine\tw1\ta1",
      "ssh:\tw1\ta1",
      "local\t\ta1",
      "\tw1\ta1",
      "local\tw1\t",
      "local\tw1\ta1\tmore",
    ])
      expect(parsePaneOrigin(value), String(value)).toBeUndefined();
  });
});
