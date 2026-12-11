// @vitest-environment jsdom

/**
 * What every page does with the answer a dispatch comes back with.
 *
 * An intent has an outcome, and two of the three kinds are not optional: a
 * `confirmation_required` is a question nobody has been asked yet, and a
 * rejection is a failure nobody has been told about. Dropping either is
 * silent, which is the worst way for it to be wrong — the row's Stop button
 * did exactly that for a busy Agent, and the tmux session simply stayed up.
 *
 * So the rule is stated here for every part of the window's document that
 * can dispatch, in one file rather than four near-copies: **a question is
 * put where it can be seen, and a failure is handed to main.** Three parts
 * draw no modals, so their confirmation goes to main, which opens it in the
 * document's modal layer; the questions' own context is the one place a
 * question can be both seen and answered, so it holds its own.
 *
 * A part that is added and forgets this is a part whose buttons quietly do
 * nothing. The list below is the list of parts that can dispatch.
 */

import "@testing-library/jest-dom/vitest";
import { EMPTY_BOARD } from "../../ipc/contract";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { AppIntent, AppOutcome, AppSnapshot } from "../../ipc/appShell";
import { reportUnhandled, subscribeToUnhandled } from "../failure";
import { raiseUnlessReported } from "./pageModel";
import { shellBridge } from "../window/bridge";
import { ShellPageProvider, useShellPage } from "../ShellPageContext";
import { SidebarProvider, useSidebar } from "../sidebar/SidebarContext";
import { AgentsProvider, useAgents } from "../agents/AgentsContext";
import { PickerProvider, usePicker } from "../picker/PickerContext";
import {
  ON_SCRATCH,
  SCRATCH_ID,
  scratchWorkspace,
} from "../components/sidebar/scratchFixture";

const AGENT_ID = "5d7fd0e2-2a0e-4a2b-9f3e-9a1a0a0b1c2d";
const CONFIRMATION_ID = "0d2f8f8e-1f37-4a1f-9b3d-1b0a5a5c6d7e";

const SNAPSHOT = {
  schemaVersion: 1,
  revision: 1,
  readiness: "ready",
  editorHost: { status: "ready", host: "local" },
  layout: { kind: "unavailable" },
  selection: { context: ON_SCRATCH, presentation: "full" },
  sidebar: { width: 240, collapsed: false },
  splitRatio: 0.55,
  smartButtons: {},
  scratchWorkspaceId: SCRATCH_ID,
  workspaces: [scratchWorkspace()],
} as unknown as AppSnapshot;

const CONFIRMATION_REQUIRED = {
  kind: "confirmation_required",
  confirmationId: CONFIRMATION_ID,
  purpose: { kind: "agent_stop", agentId: AGENT_ID, terminal: false },
  snapshot: SNAPSHOT,
} as unknown as AppOutcome;

/** Everything a page's model client subscribes to, answering with nothing. */
function bridge(dispatch: () => Promise<AppOutcome>) {
  return {
    getSnapshot: async () => SNAPSHOT,
    replay: async () => ({ cursor: 0, events: [], snapshot: SNAPSHOT }),
    onSnapshot: () => () => undefined,
    dispatch,
    getAppearance: async () => ({ sequence: 1 }),
    onAppearance: () => () => undefined,
    getWindowTitle: async () => "DevHub",
    onWindowTitle: () => () => undefined,
    getRepositoryStatus: async () => ({ sequence: 0, workspaces: [] }),
    getOrchestratorBoard: async () => EMPTY_BOARD,
    onOrchestratorBoard: () => () => undefined,
    onRepositoryStatus: () => () => undefined,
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
    showTooltip: () => undefined,
    hideTooltip: () => undefined,
    closeWorkspace: async () => undefined,
    openLink: async () => undefined,
    previewLayout: async () => undefined,
    focusSurface: async () => undefined,
    openSettings: async () => undefined,
    chooseWorkspaceFolder: async () => undefined,
    writeClipboard: async () => undefined,
    closeModal: async () => undefined,
  };
}

/**
 * Raise one intent through the page's own context and draw nothing.
 *
 * The button that raises it is not the subject — which function the page hands
 * its controls is. Every page is asked through its own `dispatch`, because
 * that is the member every control in it reaches for.
 */
function Raise({ dispatch }: { dispatch: (intent: AppIntent) => unknown }) {
  void dispatch({ type: "stop_agent", agentId: AGENT_ID });
  return null;
}

interface Page {
  readonly name: string;
  readonly Provider: (props: { children: ReactNode }) => ReactNode;
  readonly Raise: () => ReactNode;
  /** Where this page's confirmation is supposed to end up. */
  readonly holdsItsOwn: boolean;
}

const PAGES: readonly Page[] = [
  {
    name: "the window's own page",
    Provider: ShellPageProvider,
    Raise: () => <Raise dispatch={useShellPage().dispatch} />,
    holdsItsOwn: false,
  },
  {
    name: "the Sidebar",
    Provider: SidebarProvider,
    Raise: () => <Raise dispatch={useSidebar().dispatch} />,
    holdsItsOwn: false,
  },
  {
    name: "the Agents",
    Provider: AgentsProvider,
    Raise: () => <Raise dispatch={useAgents().dispatch} />,
    holdsItsOwn: false,
  },
  {
    name: "the questions",
    Provider: PickerProvider,
    Raise: () => {
      const { dispatch, pendingConfirmation } = usePicker();
      return (
        <>
          <Raise dispatch={dispatch} />
          {pendingConfirmation ? (
            <span>held {pendingConfirmation.confirmationId}</span>
          ) : null}
        </>
      );
    },
    holdsItsOwn: true,
  },
];

afterEach(cleanup);

describe("a question a dispatch came back with", () => {
  for (const page of PAGES) {
    it(`is not dropped by ${page.name}`, async () => {
      const openModal = vi.fn(async () => "modal-1");
      window.devhub = {
        ...bridge(async () => CONFIRMATION_REQUIRED),
        openModal,
      } as never;
      const { Provider, Raise: Trigger } = page;
      render(
        <Provider>
          <Trigger />
        </Provider>,
      );

      if (page.holdsItsOwn) {
        // The sheet is drawn here, so the question stays here. Handing it to
        // main would be this page asking main to ask this page.
        await waitFor(() => {
          expect(
            screen.getByText(`held ${CONFIRMATION_ID}`),
          ).toBeInTheDocument();
        });
        expect(openModal).not.toHaveBeenCalled();
        return;
      }
      // This page draws no modals, so the question goes to main, which puts it
      // on the `picker` view — the one page that can both show and answer it.
      await waitFor(() => {
        expect(openModal).toHaveBeenCalledWith({
          kind: "close-confirmation",
          confirmationId: CONFIRMATION_ID,
          purpose: { kind: "agent_stop", agentId: AGENT_ID, terminal: false },
        });
      });
    });
  }
});

describe("a dispatch that failed", () => {
  for (const page of PAGES) {
    it(`is raised by ${page.name} rather than swallowed`, async () => {
      const raiseFailure = vi.fn();
      window.devhub = {
        ...bridge(() => Promise.reject(new Error("main refused it"))),
        openModal: async () => "modal-1",
        raiseFailure,
      } as never;
      const { Provider, Raise: Trigger } = page;
      render(
        <Provider>
          <Trigger />
        </Provider>,
      );

      // Where it is *drawn* is main's decision (`publishAudience.ts`). What a
      // page owes is that the failure leaves it at all.
      await waitFor(() => {
        expect(raiseFailure).toHaveBeenCalled();
      });
    });
  }
});

describe("a dispatch refused with a failure main already drew", () => {
  for (const page of PAGES) {
    it(`is not raised again by ${page.name}`, async () => {
      const raiseFailure = vi.fn();
      const dispatch = vi.fn(() =>
        Promise.reject(
          new Error(
            JSON.stringify({
              code: "workspace_unavailable",
              summary: "ワークスペースを使用できません。",
              detail: "/src/api could not be opened as a workspace",
              module: "workspace",
              runtimeVersion: "0.0.0",
              timestampMs: 1,
              actions: [],
              reported: true,
            }),
          ),
        ),
      );
      window.devhub = {
        ...bridge(dispatch),
        openModal: async () => "modal-1",
        raiseFailure,
      } as never;
      const { Provider, Raise: Trigger } = page;
      render(
        <Provider>
          <Trigger />
        </Provider>,
      );

      // It was drawn where its subject is when it happened; a second raise
      // is a second notice for one failure.
      await waitFor(() => {
        expect(dispatch).toHaveBeenCalled();
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(raiseFailure).not.toHaveBeenCalled();
    });
  }
});

describe("an unawaited request refused with a failure main already drew", () => {
  const drawn = (reported: boolean) =>
    new Error(
      JSON.stringify({
        code: "workspace_unavailable",
        summary: "ワークスペースを使用できません。",
        module: "workspace",
        runtimeVersion: "0.0.0",
        timestampMs: 1,
        actions: [],
        ...(reported ? { reported: true } : {}),
      }),
    );

  /**
   * The document listens once (`shell/main.tsx`), however many of its parts
   * can dispatch: one failure nobody awaited is one notice, and one main
   * already drew is none.
   */
  it("is raised once by the document, and not again when main drew it", () => {
    const raiseFailure = vi.fn();
    window.devhub = {
      ...bridge(async () => CONFIRMATION_REQUIRED),
      openModal: async () => "modal-1",
      raiseFailure,
    } as never;
    const stop = subscribeToUnhandled((error) => {
      raiseUnlessReported(shellBridge(), error);
    });
    try {
      // Every part that can dispatch, drawn as the document draws them.
      render(
        <>
          {PAGES.map(({ name, Provider }) => (
            <Provider key={name}>{null}</Provider>
          ))}
        </>,
      );
      reportUnhandled(drawn(false));
      expect(raiseFailure).toHaveBeenCalledTimes(1);
      raiseFailure.mockClear();
      reportUnhandled(drawn(true));
      expect(raiseFailure).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });
});
