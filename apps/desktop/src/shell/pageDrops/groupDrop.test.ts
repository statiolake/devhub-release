// @vitest-environment jsdom

/**
 * An Agent dragged onto an Agent's page, or the group's (`groupDrop.ts`):
 * said while it is in the air, of what main answers once for the drag.
 */

import { kindPage } from "../../model/pageKinds.js";
import { nextMoment } from "../../model/waiting.testKit.js";
import { anAgentId, aWorkspaceId, aPageId } from "../../model/ids.testKit.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupRoster } from "../../model/grouping";
import { groupDrop } from "./groupDrop";
import type { DraggedPage, PageOver } from "./registry";
import { shellBridgeOf } from "../bridge.testKit.js";

afterEach(() => {
  delete (window as { devhub?: unknown }).devhub;
});

function world(roster: () => Promise<GroupRoster>) {
  const asked = vi.fn(roster);
  const group = vi.fn(() => Promise.resolve());
  window.devhub = shellBridgeOf({
    groupRoster: asked,
    groupAgents: group,
  });
  const element = document.createElement("div");
  const again = vi.fn();
  const over = (dragged: DraggedPage): PageOver => ({
    page: "page:w1:agent:r",
    element,
    target: element,
    dragged,
    again,
  });
  return { asked, group, again, over, element };
}

const writer = (): DraggedPage => ({
  by: "pane",
  workspaceId: aWorkspaceId("w1"),
  of: "agent",
  page: anAgentId("w"),
});

const NOBODY: GroupRoster = {
  members: [],
  others: [
    { agentId: anAgentId("w"), name: "writer" },
    { agentId: anAgentId("r"), name: "reviewer" },
    { agentId: anAgentId("t"), name: "tui", refusal: "読めません。" },
  ],
};

describe("an Agent dragged onto another", () => {
  it("takes nothing until main has answered, once for the drag, and then says what it does", async () => {
    const { asked, again, over, element, group } = world(() =>
      Promise.resolve(NOBODY),
    );
    const drop = groupDrop(aWorkspaceId("w1"), anAgentId("r"));
    const drag = over(writer());
    expect(drop.over(drag)).toHaveProperty("refused");
    await nextMoment();
    expect(again).toHaveBeenCalledOnce();
    expect(drop.over(drag)).toEqual({
      effect: "move",
      mark: element,
      says: "グループにする: reviewer と writer",
    });
    expect(asked).toHaveBeenCalledOnce();
    await drop.take(drag);
    expect(group).toHaveBeenCalledWith("w1", "w", "r");
    // Another drag asks again: who is in the group has moved since.
    drop.over(over(writer()));
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("says why it cannot", async () => {
    const { over } = world(() => Promise.resolve(NOBODY));
    const drop = groupDrop(aWorkspaceId("w1"), anAgentId("t"));
    const drag = over(writer());
    drop.over(drag);
    await nextMoment();
    expect(drop.over(drag)).toEqual({
      refused: "グループにできません",
      reason: "tui: 読めません。",
    });
  });

  it("leaves what is no Agent, and the Agent itself, to the layout", () => {
    const { asked, over } = world(() => Promise.resolve(NOBODY));
    expect(
      groupDrop(aWorkspaceId("w1"), anAgentId("r")).over(
        over({ ...writer(), ...kindPage("terminal", aPageId("w")) }),
      ),
    ).toBeUndefined();
    expect(
      groupDrop(aWorkspaceId("w1"), anAgentId("w")).over(over(writer())),
    ).toBeUndefined();
    expect(asked).not.toHaveBeenCalled();
  });
});
