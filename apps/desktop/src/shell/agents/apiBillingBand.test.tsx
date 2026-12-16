// @vitest-environment jsdom

/**
 * The "API" band over a conversation follows the Agent's billing as the
 * snapshot says it (`AgentWire.billing`, `billingVia`): there for as long as
 * the session is billed to a key, whatever its turns are doing, and saying
 * why.
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentWire, AppSnapshot } from "../../ipc/appShell";
import { AgentPane } from "./AgentPane";
import { ApiBillingBand } from "./ConversationPane";
import { holdingAll } from "../model/modelFixture";

vi.mock("./ConversationPane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ConversationPane")>();
  return {
    ...actual,
    // The pane's band, alone: the conversation under it is not under test.
    ConversationPane: ({
      apiBilling,
      hidden,
    }: {
      apiBilling?: AgentWire["billingVia"];
      hidden: boolean;
    }) =>
      apiBilling !== undefined && !hidden ? (
        <actual.ApiBillingBand via={apiBilling} />
      ) : null,
  };
});
vi.mock("./SmartButtons", () => ({ SmartButtons: () => null }));
vi.mock("../components/shell/InjectionStatus", () => ({
  InjectionStatus: () => null,
}));

afterEach(cleanup);

function snapshot(
  billing: Partial<Pick<AgentWire, "billing" | "billingVia">>,
  status: string,
): AppSnapshot {
  return {
    smartButtons: {},
    workspaces: [
      {
        id: "w-1",
        label: "example",
        state: { kind: "available" },
        agents: [
          {
            id: "gui-1",
            displayName: "Fixer",
            workspaceId: "w-1",
            presentation: "gui",
            status,
            controlState: { kind: "running" },
            injection: { queued: 0, waitingFor: "nothing_queued" },
            ...billing,
          },
        ],
      },
    ],
  } as unknown as AppSnapshot;
}

describe("the API band", () => {
  it("says why: DevHub's switch until the reset, or the profile's key", () => {
    render(<ApiBillingBand via="api_switch" />);
    expect(screen.getByText("API")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Claude のサブスクリプションがリセットされるまで API キーで実行中",
      ),
    ).toBeInTheDocument();
    cleanup();
    render(<ApiBillingBand via="profile" />);
    expect(
      screen.getByText("プロファイルが渡す API キーで実行中"),
    ).toBeInTheDocument();
  });

  it("stays over the conversation between turns, for either reason, and goes once it is off the API", () => {
    const pane = (snap: AppSnapshot) => (
      <AgentPane
        holds={holdingAll(snap)}
        activeKey="agent:gui-1"
        presentation="gui"
      />
    );
    for (const billingVia of ["api_switch", "profile"] as const) {
      const { rerender, container, unmount } = render(
        pane(snapshot({ billing: "api", billingVia }, "working")),
      );
      for (const status of ["idle", "working", "idle"]) {
        rerender(pane(snapshot({ billing: "api", billingVia }, status)));
        expect(
          container.querySelectorAll(".conversation-billing"),
        ).toHaveLength(1);
      }
      rerender(pane(snapshot({}, "idle")));
      expect(container.querySelector(".conversation-billing")).toBeNull();
      unmount();
    }
  });
});
