// @vitest-environment jsdom

/**
 * An Agent row's line keeps only what fits whole (`.row-text`), so the order
 * is what is lost first: the account and API tags go before the model.
 */

import { bareSnapshot } from "../../snapshot.fixture";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentRow,
  SCRATCH_ID,
  scratchWorkspace,
} from "../../../ipc/appShell.testKit";
import { sidebarBridge, sidebarValue, SidebarOf } from "./mount.testKit.js";
import { anAgentProfileId } from "../../../model/ids.testKit.js";

window.devhub = sidebarBridge();

afterEach(cleanup);

describe("an Agent moved to another account, on API billing", () => {
  it("has both tags before its model on its row", () => {
    const scratch = scratchWorkspace();
    const snapshot = bareSnapshot({
      workspaces: [
        {
          ...scratch,
          agents: [
            agentRow("a-1", SCRATCH_ID, {
              profile: {
                id: anAgentProfileId("claude"),
                kind: "claude",
                chosenModel: "opus",
              },
              name: "Fixer",
              named: true,
              ordinal: 1,
              model: "opus",
              billing: "api",
              account: "Claude (B)",
            }),
          ],
        },
      ],
    });
    const value = sidebarValue({ dispatch: vi.fn() });

    const { container } = render(
      <SidebarOf value={value} snapshot={snapshot} />,
    );

    expect(
      [...container.querySelectorAll(".row-text .row-model")].map(
        (tag) => tag.textContent,
      ),
    ).toEqual(["API", "Claude (B)", "opus"]);
  });

  it("has no model badge where its start chose none: DevHub's default is not a choice", () => {
    const scratch = scratchWorkspace();
    const snapshot = bareSnapshot({
      workspaces: [
        {
          ...scratch,
          agents: [
            agentRow("a-1", SCRATCH_ID, {
              name: "Claude 1",
              ordinal: 1,
              // `[agents.claude] model` put it on its command line.
              model: "opus",
            }),
          ],
        },
      ],
    });
    const value = sidebarValue({ dispatch: vi.fn() });
    const { container } = render(
      <SidebarOf value={value} snapshot={snapshot} />,
    );
    expect(container.querySelectorAll(".row-text .row-model")).toHaveLength(0);
  });
});
