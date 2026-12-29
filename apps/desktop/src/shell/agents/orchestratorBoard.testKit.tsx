/**
 * The Orchestrator's board in a test: `window.devhub` with every call it makes
 * to watch, a board to show, the ways to mount it, and what a test puts back
 * after each. Importing it installs them.
 */

/**
 * The Orchestrator's board in a test: `window.devhub` with every call it makes
 * to watch, a board to show, the ways to mount it, and what a test puts back
 * after each. Importing it installs them.
 */

import { machineWith } from "../conversation/pathLinks.testKit";
import { fakeResizeObserver } from "../resizing.testKit";
import { aTaskAgentWire } from "../../ipc/orchestratorBoard.testKit";
import { anAgentId } from "../../model/ids.testKit";
import type { NavigationDirection } from "../../model/navigationHistory";
import { parseGitHubItemUrl } from "../../model/github";
import {
  taskId,
  escalationId,
  type TaskId,
} from "../../model/orchestrationIds";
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

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */

/** A task's cards from URLs, as the wire carries them: its Issue and pull requests. */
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

/** The files an escalation's thread may draw, by absolute path. */
export const FILES: Record<string, Uint8Array> = {
  "/w/payments/out/shot.png": new Uint8Array([137, 80, 78, 71]),
  "/w/wt/src/auth/login.ts": new Uint8Array(),
  "/w/payments/src/auth/retry.ts": new Uint8Array(),
  // In no open Workspace: the Orchestrator's own Neovim opens it.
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
      : { mediaType: "", bytes: FILES[path], signature: "1" },
  ),
);

/** The native menu: dismissed, unless a test says what is chosen. */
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

/** The board is the plan's diagram, its task nodes buttons: there is no tab to choose. */
export function toGraph() {
  // Kept as the tests' name for "looking at the diagram".
}

export function boardSection(): HTMLElement {
  return screen.getByRole("region", { name: "Orchestrator のボード" });
}

export const NOW = Date.now();

/**
 * The button of the gate task %1 waits at (`PLAN`); with `standing`, only as
 * long as it says that it stands so.
 */
export const gateButton = (standing?: "回答待ち") =>
  screen.getByRole("button", {
    name:
      standing === undefined
        ? /%1 本番マイグレーションの実行承認/u
        : /%1 本番マイグレーションの実行承認: 回答待ち/u,
  });

/** The popover a row, a chip or a task of the board opens, or `null`. */
export const openPopover = () =>
  document.querySelector<HTMLElement>(".orchestrator-graph-popover");

/** Where a Workspace of these tests is: this Mac. */
export const LOCAL = { kind: "local" } as const;

export const BOARD: OrchestratorBoardWire = {
  ...EMPTY_BOARD,
  revision: 1,
  orchestratorAgentId: anAgentId("orch"),
  tasks: [
    askingTask(taskId(1), {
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
          id: escalationId(1),
          taskId: taskId(1),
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
      id: taskId(2),
      title: "リトライ方針",
      updatedAt: NOW - 300_000,
      escalations: [
        questionWire({
          id: escalationId(2),
          taskId: taskId(2),
          title: "リトライ方針",
          state: "answered",
          question: { markdown: "A or B?", at: NOW - 600_000 },
          answer: { markdown: "A で", at: NOW - 300_000 },
        }),
      ],
    }),
  ],
};

/** What the page reported as failed (`useAgents().reportFailure`). */
export const reportFailure = vi.fn();

let mover: ((taskId: TaskId) => void) | undefined;

/** Says what moves the mounted pane, as the model does (`orchestratorView`). */
export function movedBy(move: (taskId: TaskId) => void): void {
  mover = (taskId) => {
    act(mainHasSaid);
    move(taskId);
  };
}

/** The model moves the pane onto a task's page. */
export function moveTo(taskId: TaskId): void {
  mover!(taskId);
}

/**
 * A task's full page, as the person reaches it: a link to its question
 * (`devhub:escalation/N`), which the model turns into a move of the pane.
 * `target` names the task: its node, whose details' head says the number.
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
    moveTo(taskId(id));
  });
}

/** The page's items in the window's status bar, as the bar would show them. */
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
 * The board under a model that keeps Back and Forward: the snapshot's
 * `orchestratorView` and `historyEntry` are set by the test as the model
 * would set them, and every intent the pane sends is recorded.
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
    /** What the pane said, in order. */
    said: () =>
      dispatch.mock.calls
        .map(([intent]) => intent as { type: string })
        .filter(
          (intent) =>
            intent.type === "show_orchestrator_view" ||
            intent.type === "leave_orchestrator_view",
        ),
    /** The model moved the pane (Back, Forward, a link) onto `at`. */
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
    /** The pane's own word arrived back as the model's state. */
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
 * The Orchestrator row selected or not, as `AgentsApp` draws it: the left
 * pane unmounts while another place is shown, and mounts again on return.
 */
export function mountScreen(
  board: OrchestratorBoardWire = BOARD,
  workspaces: readonly WorkspaceWire[] = [],
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  // One, as the page's own is (`useRaiseFailure`).
  const reportFailure = vi.fn();
  /** Where main holds the pane, shown or not. */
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
    /** Another place is selected. */
    leave: (now: OrchestratorBoardWire = board) => {
      rerender(view(false, now));
    },
    /** The Orchestrator row again. */
    back: (now: OrchestratorBoardWire = board) => {
      rerender(view(true, now));
    },
  };
}
