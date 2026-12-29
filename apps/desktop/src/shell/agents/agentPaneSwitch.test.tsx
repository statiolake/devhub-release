// @vitest-environment jsdom

/**
 * Switching Agents is unhiding a pane: every running Agent's surface stays
 * mounted, the same component and the same element, whichever is selected.
 * What used to look like a pane drawn afresh — its entries rising in again —
 * was the browser restarting animations on a pane leaving `display: none`
 * (`useNoReplayOnShow` in `conversation/freshEntries.ts`), not a remount.
 */

import { agentRow, workspaceRow } from "../../ipc/appShell.testKit";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit";
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentWire, AppSnapshotWire } from "../../ipc/appShell";
import { AgentPane } from "./AgentPane";
import { holdingAll } from "../model/model.fixture";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import { isPhoneCommand } from "../../model/phoneCommands";
import { pageDropOf, resetPageDrops } from "../pageDrops/registry";
import { StatusPage } from "../statusBar/registry";
import type { ShownWork } from "./childAgents";
import { bareSnapshot } from "../snapshot.fixture.js";

const mounts: string[] = [];
const unmounts: string[] = [];
function Counted({ id, hidden }: { id: string; hidden: boolean }) {
  useEffect(() => {
    mounts.push(id);
    return () => void unmounts.push(id);
  }, [id]);
  return <div data-testid={id} data-hidden={hidden ? "" : undefined} />;
}

/** What each conversation was last given to show besides its transcript. */
const shownWork = new Map<string, ShownWork | undefined>();
vi.mock("./ConversationPane", () => ({
  ConversationPane: ({
    agent: { id },
    hidden,
    shown,
  }: {
    agent: AgentWire;
    hidden: boolean;
    shown?: ShownWork;
  }) => {
    shownWork.set(id, shown);
    return <Counted id={id} hidden={hidden} />;
  },
}));
vi.mock("../terminal/TerminalSurface", () => ({
  TerminalSurface: ({
    surfaceKey,
    hidden,
  }: {
    surfaceKey: string;
    hidden: boolean;
  }) => <Counted id={surfaceKey} hidden={hidden} />,
}));
// What floats over the pane is the selected Agent's and is drawn afresh for
// each; it is not what is under test.
vi.mock("./SmartButtons", () => ({ SmartButtons: () => null }));
// The failure's notice reads its remedies' carrier; no Agent here fails.
vi.mock("./AgentsContext", () => ({
  useAgentsPart: () => vi.fn(),
}));

afterEach(() => {
  cleanup();
  resetPageDrops();
  mounts.length = 0;
  unmounts.length = 0;
});

function agent(id: string, presentation: "gui" | "tui"): AgentWire {
  return agentRow(id, aWorkspaceId("w-1"), {
    presentation,
  });
}

function snapshot(): AppSnapshotWire {
  return bareSnapshot({
    smartButtons: {},
    workspaces: [
      workspaceRow("w-1", "example", {
        state: { kind: "available" },
        agents: [
          agent("gui-1", "gui"),
          agent("gui-2", "gui"),
          agent("tui-1", "tui"),
        ],
      }),
    ],
  });
}

describe("switching Agents", () => {
  it("mounts each running Agent's surface once, and only unhides it", () => {
    // The two pages side by side, as main lays them: the terminal Agents'
    // and the GUI Agents', each with its own pool.
    const pane = (activeKey: string | undefined) => (
      <>
        <AgentPane
          holds={holdingAll(snapshot())}
          activeKey={activeKey}
          presentation="tui"
        />
        <AgentPane
          holds={holdingAll(snapshot())}
          activeKey={activeKey}
          presentation="gui"
        />
      </>
    );
    const { rerender, getByTestId } = render(pane("agent:gui-1"));
    const first = getByTestId("gui-1");
    for (const key of [
      "agent:gui-2",
      "agent:tui-1",
      undefined,
      "agent:gui-1",
      "agent:gui-2",
    ]) {
      rerender(pane(key));
    }
    expect([...mounts].sort()).toEqual(["agent:tui-1", "gui-1", "gui-2"]);
    expect(unmounts).toEqual([]);
    expect(getByTestId("gui-1")).toBe(first);
    expect(first).toHaveAttribute("data-hidden");
    expect(getByTestId("gui-2")).not.toHaveAttribute("data-hidden");
  });
});

describe("an Agent shown in another's conversation", () => {
  it("is given to its parent's conversation with the delivery it handles; no other conversation has it", () => {
    const given = snapshot();
    const [workspace] = given.workspaces;
    const all: AppSnapshotWire = {
      ...given,
      workspaces: [
        {
          ...workspace!,
          agents: [
            ...workspace!.agents,
            {
              ...agent("fork-of-1", "gui"),
              drawn: { status: "working", unread: undefined },
              parent: "gui-1",
            } as AgentWire,
          ],
        },
      ],
    };
    const fork = {
      key: "fork-1",
      agentId: anAgentId("fork-of-1"),
      label: "!12 の対応",
      state: "working" as const,
      tasks: [],
      queuedAt: 0,
      startedAt: 0,
    };
    const waits = {
      key: "fork-2",
      label: "%7 の対応",
      state: "queued" as const,
      tasks: [],
      queuedAt: 0,
      held: { kind: "starting" as const },
    };
    holdingAll(all, {
      ...EMPTY_BOARD,
      orchestratorAgentId: anAgentId("gui-1"),
      forks: [fork, waits],
    });
    const { queryByTestId } = render(
      <AgentPane
        holds={[anAgentId("gui-1"), anAgentId("gui-2")]}
        activeKey="agent:gui-1"
        presentation="gui"
      />,
    );
    expect(queryByTestId("fork-of-1")).toBeNull();
    expect(shownWork.get("gui-1")).toMatchObject({
      agents: [
        { agent: { id: "fork-of-1", drawn: { status: "working" } }, fork },
      ],
      deliveries: [waits],
    });
    expect(shownWork.get("gui-2")).toBeUndefined();
  });
});

describe("the two pages", () => {
  it("each mount only their own Agents: the terminals one page, the conversations the other", () => {
    for (const presentation of ["tui", "gui"] as const) {
      mounts.length = 0;
      const { unmount, container } = render(
        <AgentPane
          holds={holdingAll(snapshot())}
          activeKey="agent:gui-1"
          presentation={presentation}
        />,
      );
      expect([...mounts].sort()).toEqual(
        presentation === "gui" ? ["gui-1", "gui-2"] : ["agent:tui-1"],
      );
      // The Agent on screen is the other page's: this one draws nothing.
      expect(
        container.querySelector(".agent-pane")?.hasAttribute("hidden"),
      ).toBe(presentation === "tui");
      unmount();
    }
  });
});

describe("an Agent dropped on the page", () => {
  it("is taken where the page has groups, and not on the phone's; files are on both", () => {
    const pane = (mayRun?: typeof isPhoneCommand) => (
      <StatusPage.Provider value="agent-page">
        <AgentPane
          holds={holdingAll(snapshot())}
          activeKey="agent:gui-1"
          presentation="gui"
          {...(mayRun === undefined ? {} : { mayRun })}
        />
      </StatusPage.Provider>
    );
    const { rerender } = render(pane());
    expect(pageDropOf("agent-page").page).toBeDefined();
    rerender(pane(isPhoneCommand));
    expect(pageDropOf("agent-page").page).toBeUndefined();
    expect(pageDropOf("agent-page").files).toBeDefined();
  });
});
