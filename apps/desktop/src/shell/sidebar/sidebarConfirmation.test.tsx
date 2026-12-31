// @vitest-environment jsdom

/** A row's button raises its intent through the page (`useSidebarDispatch`). */

import { aWorkspaceId, anAgentId } from "../../model/ids.testKit";
import { bareSnapshot } from "../snapshot.fixture";
import "@testing-library/jest-dom/vitest";
import { EMPTY_BOARD } from "../../ipc/orchestratorBoard";
import type { ModalRequest } from "../../ipc/modals";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentProfilesWire, AppOutcomeWire } from "../../ipc/appShell";
import type { SidebarBridge } from "../../ipc/contract";
import { SidebarApp } from "./SidebarApp";
import {
  agentRow,
  workspaceRow,
  scratchWorkspace,
  anAppearance,
  confirmationRequired,
  rootedAt,
} from "../../ipc/appShell.testKit";
import { standing } from "../../ipc/standing";
import { fakeOf } from "../../model/fake.testKit";

const AGENT_ID = anAgentId("5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d");
const WORKSPACE_ID = aWorkspaceId("63752e9f-c93d-4d49-87f0-70f352eea8b0");
const CONFIRMATION_ID = "0d2f8f8e-1f37-4a1f-9b3d-1b0a5a5c6d7e";

const SNAPSHOT = bareSnapshot({
  revision: 7,
  showing: WORKSPACE_ID,
  selection: { context: { kind: "agent", agentId: AGENT_ID } },
  sidebar: { width: 240, collapsed: false },
  workspaces: [
    scratchWorkspace(),
    workspaceRow(WORKSPACE_ID, "folderA", {
      ...rootedAt("/tmp/folderA"),
      groupKey: "/tmp/folderA",
      agents: [
        agentRow(AGENT_ID, WORKSPACE_ID, {
          name: "claude 1",
          ordinal: 1,
          drawn: { status: "working", unread: undefined },
        }),
      ],
    }),
  ],
});

const APPEARANCE = anAppearance();

const PROFILES: AgentProfilesWire = {
  availability: "available",
  profiles: [],
};

const CONFIRMATION_REQUIRED = confirmationRequired(
  CONFIRMATION_ID,
  AGENT_ID,
  SNAPSHOT,
);

function mount() {
  const openModal = vi.fn(async (_request: ModalRequest) => "modal-1");
  const dispatch = vi.fn(
    async (): Promise<AppOutcomeWire> => CONFIRMATION_REQUIRED,
  );
  window.devhub = fakeOf<SidebarBridge>("SidebarBridge", {
    onSnapshot: standing(SNAPSHOT),
    dispatch,
    onAppearance: standing(APPEARANCE),
    onOrchestratorBoard: standing(EMPTY_BOARD),
    onRepositoryStatus: standing({ workspaces: [] }),
    onUsageLimits: standing({ clis: [] }),
    onAgentProfiles: standing(PROFILES),
    onTheme: () => () => undefined,
    onFocusSidebar: () => () => undefined,
    onPromptCaches: () => () => undefined,
    onChordKeys: () => () => undefined,
    openModal,
    closeWorkspace: async () => undefined,
    openLink: async () => undefined,
    focusSurface: async () => undefined,
    raiseFailure: () => undefined,
  });
  render(<SidebarApp />);
  return { dispatch, openModal };
}

describe("a row's Stop button, on an Agent that is doing something", () => {
  afterEach(cleanup);

  it("asks the question main answered it with", async () => {
    const { dispatch, openModal } = mount();

    const stop = await screen.findByLabelText("「claude 1」を閉じる");
    fireEvent.click(stop);

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        kind: "request_close_agent",
        agentId: AGENT_ID,
      });
    });
    await waitFor(() => {
      expect(openModal).toHaveBeenCalledWith({
        kind: "close-confirmation",
        confirmationId: CONFIRMATION_ID,
        purpose: { kind: "agent_close", agentId: AGENT_ID },
      });
    });
  });
});
