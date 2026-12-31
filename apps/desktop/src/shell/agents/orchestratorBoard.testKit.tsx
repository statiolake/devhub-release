/**
 * The Orchestrator's board in a test. Importing it puts `window.devhub` in
 * place, and what puts everything back after each test.
 */

import { anEscalationId, aTaskId } from "../../model/ids.testKit.js";
import { embedType } from "../../main/agent/conversation/embedFiles";
import { machineWith } from "../conversation/pathLinks.testKit";
import { fakeResizeObserver } from "../resizing.testKit";
import { aTaskAgentWire } from "../../ipc/orchestratorBoard.testKit";
import { anAgentId } from "../../model/ids.testKit";
import type { NavigationDirection } from "../../model/navigationHistory";
import { parseGitHubItemUrl } from "../../model/github";
import type { TaskId } from "../../model/ids";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
  type TaskWire,
} from "../../ipc/orchestratorBoard";
import { AgentsValueProvider } from "./AgentsContext";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { forgetEntryStates } from "./orchestratorHistory";
import {
  StatusPage,
  resetStatus,
  statusItems,
  type StatusItem,
} from "../statusBar/registry";
import { askingTask, questionWire, taskWire } from "./task.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { shedMotion } from "../motion.testKit";
import { agentsValue, mainHasSaid } from "./agents.fixture";
import { boardBridge } from "./quietBridge.testKit.js";
import { bareSnapshot } from "../snapshot.fixture.js";
import type {
  WorkspaceWire,
  OrchestratorViewStateWire,
} from "../../ipc/appShell.js";
import type { ShellBridge } from "../../ipc/contract.js";

/** By the URLs of its Issue and pull requests. */
export function cardsOf(
  urls: readonly string[],
): Pick<TaskWire, "issue" | "pulls"> {
  const row = (url: string) => parseGitHubItemUrl(url)!;
  const issue = urls.find((url) => url.includes("/issues/"));
  const pulls = urls.filter((url) => url.includes("/pull/"));
  return {
    ...(issue === undefined ? {} : { issue: row(issue) }),
    ...(pulls.length === 0 ? {} : { pulls: pulls.map(row) }),
  };
}

export const answerEscalation = vi.fn<ShellBridge["answerEscalation"]>(() =>
  Promise.resolve(),
);

export const sendOrchestratorInstruction = vi.fn<
  ShellBridge["sendOrchestratorInstruction"]
>(() => Promise.resolve());

/** By absolute path. */
export const FILES: Record<string, Uint8Array> = {
  "/w/payments/out/shot.png": new Uint8Array([137, 80, 78, 71]),
  "/w/wt/src/auth/login.ts": new Uint8Array(),
  "/w/payments/src/auth/retry.ts": new Uint8Array(),
  // In no open Workspace: the Orchestrator's own opens it.
  "/elsewhere/notes/plan.md": new Uint8Array(),
  "/abs/flow.svg": new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>',
  ),
};

export const resolveEscalationPaths = machineWith(() => Object.keys(FILES));

const readEscalationEmbed = vi.fn((path: string) =>
  Promise.resolve(
    FILES[path] === undefined
      ? null
      : { mediaType: embedType(path)!, bytes: FILES[path], signature: "1" },
  ),
);

/** Dismissed, unless a test says what is chosen. */
export const openLink = vi.fn((_url: string) => Promise.resolve());

export const showContextMenu = vi.fn(
  (_request: unknown): Promise<string | undefined> =>
    Promise.resolve(undefined),
);

export const moveOrchestratorTask = vi.fn(() => Promise.resolve());

export const resumeAgent = vi.fn<ShellBridge["resumeAgent"]>(() =>
  Promise.resolve("resumed-agent"),
);

export const copyText = vi.fn((_text: string) => Promise.resolve());

export const openLinkedFile = vi.fn(() => Promise.resolve());

export const openOrchestratorFile = vi.fn(() => Promise.resolve());

export const runTaskCommand = vi.fn(() => Promise.resolve());

export const endDirectTalk = vi.fn((_agentId: string) => Promise.resolve());

window.devhub = boardBridge({
  endDirectTalk,
  showContextMenu,
  copyText,
  openLinkedFile,
  openOrchestratorFile,
  runTaskCommand,
  answerEscalation,
  sendOrchestratorInstruction,
  openLink,
  resumeAgent,
  readEndedConversation: () =>
    Promise.resolve({ kind: "events" as const, events: [] }),
  moveOrchestratorTask,
  resolveEscalationPaths,
  readEscalationEmbed,
});

/** What says a pane was laid out at another size. */
export const observers = fakeResizeObserver();

forgetOrchestratorMemory();
afterEach(() => {
  cleanup();
  resetStatus();
  resumeAgent.mockReset();
  forgetEntryStates();
  forgetOrchestratorMemory();
  window.sessionStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  shedMotion();
});

export function boardSection(): HTMLElement {
  return screen.getByRole("region", { name: "Orchestrator のボード" });
}

export const NOW = Date.now();

/** Task %1's node; with `standing`, only as long as it says that it stands so. */
export const gateButton = (standing?: "回答待ち") =>
  screen.getByRole("button", {
    name:
      standing === undefined
        ? /%1 本番マイグレーションの実行承認/u
        : /%1 本番マイグレーションの実行承認: 回答待ち/u,
  });

export const openPopover = () =>
  document.querySelector<HTMLElement>(".orchestrator-graph-popover");

export const LOCAL = { kind: "local" } as const;

export const BOARD: OrchestratorBoardWire = {
  ...EMPTY_BOARD,
  revision: 1,
  orchestratorAgentId: anAgentId("orch"),
  tasks: [
    askingTask(aTaskId(1), {
      title: "本番マイグレーションの実行承認",
      agents: [
        aTaskAgentWire({
          agentId: anAgentId("a1"),
          name: "payments-migration",
          status: "idle",
          live: true,
        }),
      ],
      updatedAt: NOW - 120_000,
      escalations: [
        questionWire({
          id: anEscalationId(1),
          taskId: aTaskId(1),
          title: "本番マイグレーションの実行承認",
          question: {
            markdown:
              "## 背景\n\n列を追加します。\n\n```sql\nALTER TABLE t ADD c int;\n```",
            at: NOW - 120_000,
            options: ["実行する", "保留"],
          },
        }),
      ],
    }),
    taskWire({
      id: aTaskId(2),
      title: "リトライ方針",
      updatedAt: NOW - 300_000,
      escalations: [
        questionWire({
          id: anEscalationId(2),
          taskId: aTaskId(2),
          title: "リトライ方針",
          state: "answered",
          question: { markdown: "A or B?", at: NOW - 600_000 },
          answer: { markdown: "A で", at: NOW - 300_000 },
        }),
      ],
    }),
  ],
};

export const reportFailure = vi.fn();

let mover: ((taskId: TaskId) => void) | undefined;

/** As the model moves it (`orchestratorView`). */
export function movedBy(move: (taskId: TaskId) => void): void {
  mover = (taskId) => {
    act(mainHasSaid);
    move(taskId);
  };
}

export function moveTo(taskId: TaskId): void {
  mover!(taskId);
}

/**
 * By a link to its question (`devhub:escalation/N`), which the model turns into
 * a move of the pane. `target` is its node, whose details' head says the
 * number.
 */
export function openFull(target: HTMLElement): void {
  fireEvent.click(target);
  const id = Number(
    /%(\d+)/u.exec(
      document.querySelector(
        ".orchestrator-graph-popover .orchestrator-task-head .orchestrator-node-id",
      )!.textContent,
    )![1],
  );
  fireEvent.keyDown(document.querySelector(".orchestrator-graph-popover")!, {
    key: "Escape",
  });
  act(() => {
    moveTo(aTaskId(id));
  });
}

export const BAR_PAGE = "orchestrator-under-test";

export function barItem(id: string): StatusItem {
  const item = statusItems(BAR_PAGE).find((one) => one.id === id);
  if (item === undefined)
    throw new Error(
      `no status item ${id}: ${statusItems(BAR_PAGE)
        .map((one) => one.id)
        .join(", ")}`,
    );
  return item;
}

export function mount(
  board: OrchestratorBoardWire = BOARD,
  workspaces: readonly WorkspaceWire[] = [],
  taskCommands?: AppSnapshotWire["taskCommands"],
  mayRun?: ComponentProps<typeof OrchestratorBoard>["mayRun"],
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const view = (state?: OrchestratorViewStateWire) => (
    <StatusPage value={BAR_PAGE}>
      <AgentsValueProvider
        value={agentsValue({
          board,
          dispatch,
          reportFailure,
          repositoryStatus: { workspaces: [] },
        })}
      >
        <OrchestratorBoard
          snapshot={bareSnapshot({
            workspaces,
            taskCommands,
            orchestratorView: state,
          })}
          {...(mayRun === undefined ? {} : { mayRun })}
        />
      </AgentsValueProvider>
    </StatusPage>
  );
  mainHasSaid();
  const { rerender } = render(view());
  movedBy((id) => {
    rerender(view({ view: { kind: "task", id }, arrived: "open" as const }));
  });
  return dispatch;
}

/**
 * Under a model that keeps Back and Forward: the snapshot's `orchestratorView`
 * and `historyEntry` are what the test sets.
 */
export function mountWithModel(board: OrchestratorBoardWire = BOARD) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  let state: NonNullable<AppSnapshotWire["orchestratorView"]> = {
    view: { kind: "graph" },
    arrived: "open",
  };
  let entry = 1;
  const view = () => (
    <AgentsValueProvider
      value={agentsValue({ board, dispatch, reportFailure: vi.fn() })}
    >
      <OrchestratorBoard
        snapshot={bareSnapshot({
          workspaces: [],
          orchestratorView: state,
          historyEntry: entry,
        })}
      />
    </AgentsValueProvider>
  );
  mainHasSaid();
  const { rerender } = render(view());
  movedBy((id) => {
    state = { view: { kind: "task", id }, arrived: "open" };
    entry += 1;
    rerender(view());
  });
  return {
    dispatch,
    said: () =>
      dispatch.mock.calls
        .map(([intent]) => intent as { kind: string })
        .filter(
          (intent) =>
            intent.kind === "show_orchestrator_view" ||
            intent.kind === "leave_orchestrator_view",
        ),
    /** By Back, Forward or a link. */
    move: (
      next: NonNullable<AppSnapshotWire["orchestratorView"]>["view"],
      arrived: NavigationDirection | "open",
      at: number = entry,
    ) => {
      state = { view: next, arrived };
      entry = at;
      act(() => {
        mainHasSaid();
        rerender(view());
      });
    },
    /** The pane's own word arrived back. */
    settle: (
      next: NonNullable<AppSnapshotWire["orchestratorView"]>["view"],
      at: number,
    ) => {
      state = { ...state, view: next };
      entry = at;
      act(() => {
        mainHasSaid();
        rerender(view());
      });
    },
  };
}

/**
 * As `AgentsApp` draws it: the pane unmounts while another place is shown, and
 * mounts again on return.
 */
export function mountScreen(
  board: OrchestratorBoardWire = BOARD,
  workspaces: readonly WorkspaceWire[] = [],
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  // One, as the page's own is: not another with each drawing.
  const reportFailure = vi.fn();
  let state: OrchestratorViewStateWire | undefined;
  const view = (shown: boolean, now: OrchestratorBoardWire) => (
    <AgentsValueProvider
      value={agentsValue({
        board: now,
        dispatch,
        reportFailure,
        repositoryStatus: { workspaces: [] },
      })}
    >
      {shown ? (
        <OrchestratorBoard
          snapshot={bareSnapshot({
            workspaces,
            orchestratorView: state,
          })}
        />
      ) : null}
    </AgentsValueProvider>
  );
  mainHasSaid();
  const { rerender } = render(view(true, board));
  movedBy((id) => {
    state = { view: { kind: "task", id }, arrived: "open" };
    rerender(view(true, board));
  });
  return {
    dispatch,
    leave: (now: OrchestratorBoardWire = board) => {
      rerender(view(false, now));
    },
    back: (now: OrchestratorBoardWire = board) => {
      rerender(view(true, now));
    },
  };
}
