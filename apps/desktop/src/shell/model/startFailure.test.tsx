// @vitest-environment jsdom

/**
 * A page main could not answer with its own model is DevHub failing to start.
 *
 * There used to be a window-filling "could not start" surface with Try Again
 * on the window's own page, and nothing at all on the others (the Sidebar,
 * the Agents, the questions stayed blank). The owner's rule is simpler: DevHub
 * starts and works, or says why it could not and exits. So the page draws no
 * start failure; it hands it to main (`failedToStart`), which shows a native
 * error box and exits (`main/diagnostics/mainErrors.ts`).
 */

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_BOARD } from "../../ipc/contract";
import { AppShell } from "../AppShell";
import { SidebarProvider } from "../sidebar/SidebarContext";
import { AgentsProvider } from "../agents/AgentsContext";
import { PickerProvider } from "../picker/PickerContext";

function bridge(failedToStart: (error: unknown) => void) {
  const refused = () =>
    Promise.reject(new Error("the App Shell window has not been created yet"));
  return {
    getSnapshot: refused,
    replay: refused,
    onSnapshot: () => () => undefined,
    dispatch: refused,
    failedToStart,
    raiseFailure: vi.fn(),
    getAppearance: async () => ({ sequence: 1 }),
    onAppearance: () => () => undefined,
    getWindowTitle: async () => "DevHub",
    onWindowTitle: () => () => undefined,
    onWorkbenchArea: () => () => undefined,
    getRepositoryStatus: async () => ({ sequence: 0, workspaces: [] }),
    onRepositoryStatus: () => () => undefined,
    getOrchestratorBoard: async () => EMPTY_BOARD,
    onOrchestratorBoard: () => () => undefined,
    getUsageLimits: async () => ({ clis: [] }),
    onUsageLimits: () => () => undefined,
    getAgentProfiles: async () => ({
      sequence: 1,
      availability: "available",
      profiles: [],
    }),
    onAgentProfiles: () => () => undefined,
    agentActions: async () => [],
    onAgentActions: () => () => undefined,
    onWorkspacePicker: () => () => undefined,
    onTheme: () => () => undefined,
    onMenuCommand: () => () => undefined,
    onSidebarArea: () => () => undefined,
    onChordArmed: () => () => undefined,
    onModals: () => () => undefined,
    reportBellArea: async () => undefined,
  };
}

afterEach(cleanup);

const PAGES: readonly { name: string; Page: () => ReactNode }[] = [
  { name: "the window's own page", Page: AppShell },
  {
    name: "the Sidebar",
    Page: () => (
      <SidebarProvider>
        <span />
      </SidebarProvider>
    ),
  },
  {
    name: "the Agents",
    Page: () => (
      <AgentsProvider>
        <span />
      </AgentsProvider>
    ),
  },
  {
    name: "the questions",
    Page: () => (
      <PickerProvider>
        <span />
      </PickerProvider>
    ),
  },
];

describe("a page whose first snapshot main could not give", () => {
  for (const { name, Page } of PAGES) {
    it(`is DevHub failing to start, said to main by ${name}`, async () => {
      const failedToStart = vi.fn();
      window.devhub = bridge(failedToStart) as never;
      render(<Page />);
      await waitFor(() => {
        expect(failedToStart).toHaveBeenCalledTimes(1);
      });
      expect(failedToStart.mock.calls[0]?.[0]).toMatchObject({
        detail: expect.stringContaining(
          "the App Shell window has not been created yet",
        ) as unknown,
      });
    });
  }

  it("is not drawn as a window of retries", async () => {
    const failedToStart = vi.fn();
    window.devhub = bridge(failedToStart) as never;
    render(<AppShell />);
    await waitFor(() => {
      expect(failedToStart).toHaveBeenCalled();
    });
    expect(screen.queryByLabelText("エラー表示")).not.toBeInTheDocument();
    expect(screen.queryByText("再試行")).not.toBeInTheDocument();
    expect(screen.getByText("DevHub を起動中…")).toBeInTheDocument();
  });
});
