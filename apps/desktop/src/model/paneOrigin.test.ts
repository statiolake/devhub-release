import { aNumberedAgentId, aWorkspaceId } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import { machineOfHost, THIS_MACHINE } from "./machineId.js";
import { originValue, parsePaneOrigin } from "./paneOrigin.js";

const WORKSPACE = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400b0");
const AGENT = aNumberedAgentId(1);

describe("a pane's origin", () => {
  it("is read as it was written, an Agent's and a terminal's", () => {
    for (const origin of [
      {
        machine: THIS_MACHINE,
        workspaceId: WORKSPACE,
        agentId: AGENT,
      },
      {
        machine: machineOfHost("box"),
        workspaceId: WORKSPACE,
        agentId: undefined,
      },
    ])
      expect(parsePaneOrigin(originValue(origin))).toEqual(origin);
    expect(
      originValue({
        machine: THIS_MACHINE,
        workspaceId: WORKSPACE,
        agentId: undefined,
      }),
    ).toBe(`local\t${WORKSPACE}\tnone`);
  });

  it("says nothing when it is not the three fields DevHub writes", () => {
    for (const value of [
      undefined,
      "",
      "garbage",
      `local\t${WORKSPACE}`,
      `no machine\t${WORKSPACE}\t${AGENT}`,
      `ssh:\t${WORKSPACE}\t${AGENT}`,
      `local\t\t${AGENT}`,
      `\t${WORKSPACE}\t${AGENT}`,
      `local\t${WORKSPACE}\t`,
      `local\t${WORKSPACE}\t${AGENT}\tmore`,
    ])
      expect(parsePaneOrigin(value), String(value)).toBeUndefined();
  });
});
