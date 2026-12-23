/**
 * The Orchestrator's board in a test: `window.devhub` with every call it makes
 * to watch, a board to show, the ways to mount it, and what a test puts back
 * after each. Importing it installs them.
 */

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
import { hostPlatform } from "../../model/keyNotation";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */
export const SUBMIT =
  hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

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

export const answerEscalation = vi.fn(() => Promise.resolve());

export const sendOrchestratorInstruction = vi.fn(() => Promise.resolve());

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

export const resolveEscalationPaths = vi.fn(
  (cwd: string | undefined, paths: readonly string[]) =>
    Promise.resolve(
      paths.map((path) => {
        const absolute = path.startsWith("/") ? path : `${cwd ?? ""}/${path}`;
        return absolute in FILES ? absolute : null;
      }),
    ),
);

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

export const resumeAgent = vi.fn((_agentId: string) =>
  Promise.resolve("resumed-agent"),
);

export const copyText = vi.fn((_text: string) => Promise.resolve());

export const openLinkedFile = vi.fn(() => Promise.resolve());

export const openOrchestratorFile = vi.fn(() => Promise.resolve());

export const runTaskCommand = vi.fn(() => Promise.resolve());

export const endDirectTalk = vi.fn((_agentId: string) => Promise.resolve());

window.devhub = {
  // No projection comes: what reads it (a key's name) has none.
  onSnapshot: () => () => undefined,
  saveDraft: () => Promise.resolve(true),
  onDraftElsewhere: () => () => undefined,
  onDraftPictures: () => () => undefined,
  getDraftPictures: () => Promise.resolve([]),
  addDraftPicture: () => Promise.resolve(null),
  dropDraftPicture: () => Promise.resolve(),
  endDirectTalk,
  showContextMenu,
  copyText,
  openLinkedFile,
  openOrchestratorFile,
  runTaskCommand,
  answerEscalation,
  sendOrchestratorInstruction,
  previewLayout: vi.fn(() => Promise.resolve()),
  setOrchestratorPaused: vi.fn(() => Promise.resolve()),
  openLink,
  resumeAgent,
  readEndedConversation: () =>
    Promise.resolve({ kind: "events" as const, events: [] }),
  moveOrchestratorTask,
  conversation: { resolvePaths: () => Promise.resolve([]) },
  resolveEscalationPaths,
  readEscalationEmbed,
  escalationEmbedSignature: () => Promise.resolve(null),
} as unknown as typeof window.devhub;

/** The panes' resize observers, which a test fires by hand. */
export const observed: { element: Element; run: () => void }[] = [];

vi.stubGlobal(
  "ResizeObserver",
  class {
    readonly #run: () => void;
    constructor(run: () => void) {
      this.#run = run;
    }
    observe(element: Element) {
      observed.push({ element, run: this.#run });
    }
    disconnect() {
      for (let at = observed.length - 1; at >= 0; at -= 1)
        if (observed[at]!.run === this.#run) observed.splice(at, 1);
    }
  },
);

forgetOrchestratorMemory();
afterEach(() => {
  observed.length = 0;
  cleanup();
  resetStatus();
  resumeAgent.mockReset();
  forgetEntryStates();
  forgetOrchestratorMemory();
  window.sessionStorage.clear();
  vi.clearAllMocks();
  vi.useRealTimers();
  shedMotion();
  window.matchMedia = MATCH_MEDIA;
});

/** Every page's own (`test/sharedPage.ts`), put back after `motion`. */
const MATCH_MEDIA = window.matchMedia;

/** Whether the person asked for less motion, as `matchMedia` answers it. */
export function motion(reduce: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduce && query.includes("prefers-reduced-motion: reduce"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

/** The board is the plan's diagram, its task nodes buttons: there is no tab to choose. */
export function toGraph() {
  // Kept as the tests' name for "looking at the diagram".
}

export function boardSection(): HTMLElement {
  return screen.getByRole("region", { name: "Orchestrator のボード" });
}

export const NOW = Date.now();

/** Where a Workspace of these tests is: this Mac. */
export const LOCAL = { kind: "local" } as const;

export const BOARD: OrchestratorBoardWire = {
  ...EMPTY_BOARD,
  revision: 1,
  orchestratorAgentId: "orch",
  tasks: [
    askingTask(taskId(1), {
      title: "本番マイグレーションの実行承認",
      agents: [
        {
          agentId: anAgentId("a1"),
          name: "payments-migration",
          status: "idle",
          live: true,
          resumable: false,
        },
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
  workspaces: readonly unknown[] = [],
  taskCommands?: AppSnapshotWire["taskCommands"],
  mayRun?: ComponentProps<typeof OrchestratorBoard>["mayRun"],
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  const view = (state?: object) => (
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
          snapshot={
            {
              workspaces,
              taskCommands,
              orchestratorView: state,
            } as unknown as AppSnapshotWire
          }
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
export function mountWithModel(
  board: OrchestratorBoardWire = BOARD,
  orchestrator?: { readonly id: string; readonly root: string },
) {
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
        snapshot={
          {
            workspaces:
              orchestrator === undefined
                ? []
                : [
                    {
                      ...orchestrator,
                      label: "Orchestrator",
                      location: LOCAL,
                      agents: [],
                    },
                  ],
            orchestratorWorkspaceId: orchestrator?.id,
            orchestratorView: state,
            historyEntry: entry,
          } as unknown as AppSnapshotWire
        }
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
  workspaces: readonly unknown[] = [],
) {
  const dispatch = vi.fn().mockResolvedValue(undefined);
  // One, as the page's own is (`useRaiseFailure`).
  const reportFailure = vi.fn();
  /** Where main holds the pane, shown or not. */
  let state: object | undefined;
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
          snapshot={
            {
              workspaces,
              orchestratorView: state,
            } as unknown as AppSnapshotWire
          }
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
