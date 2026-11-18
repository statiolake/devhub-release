/**
 * The Orchestrator screen's left half: three tabs — 質問 (the open questions
 * to the person, and a task opened from one, a navigation stack:
 * `navStack.ts`), ターミナル (the Orchestrator row's Workspace's terminal —
 * its editor, where `devhub <file>` in its folder opens — laid over the
 * tab's body by main, `TerminalPage`) and グラフ (the plan drawn as a
 * diagram, `planGraph.ts`, a task opened from a node the same stack).
 *
 * The right half is the orchestrator agent's own pane — an ordinary Agent
 * pane from the pool (`AgentPane`), so its conversation is exactly the one
 * every GUI Agent has. This is drawn beside it, in the same view: the
 * Orchestrator row lays the Agents view over the whole content area, and the
 * page divides it (`AgentsApp`).
 *
 * The pages read `OrchestratorBoardWire` — the tasks and the plan — and
 * writes one thing: the person's answer to a task's open question
 * (`answerEscalation`), the only door an answer has. A question is drawn with
 * the conversation's own Markdown renderer — code, math, Mermaid, SVG — so
 * what the orchestrator wrote looks the way it would in a chat answer. See
 * `docs/orchestrator.md`.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type {
  EscalationWire,
  GateWire,
  OrchestratorBoardWire,
  OrchestratorFocusHalfWire,
  TaskAgentWire,
  TaskIssueWire,
  TaskPullWire,
  TaskWire,
} from "../../ipc/contract";
import type { AgentStatus, AppSnapshot } from "../../ipc/appShell";
import { pressFocusesField } from "../conversation/fieldClick";
import {
  DEFAULT_BOARD_SHARE,
  MAX_BOARD_SHARE,
  MIN_BOARD_SHARE,
  clampBoardShare,
} from "../../ipc/appShell";
import { useMessageKeys, SEND_KEY } from "../conversation/messageKeys";
import { SendIcon } from "../conversation/icons";
import { DictationWaveform } from "../conversation/DictationWaveform";
import {
  DictationControls,
  DictationTentative,
  useFieldDictation,
} from "../conversation/FieldDictation";
import type { VoiceApi } from "../../ipc/voice";
import { StatusMark } from "../components/sidebar/StatusMark";
import { useAgents } from "./AgentsContext";
import { devhub } from "./client";
import { useGlide } from "../glide";
import { focusIsOurs, useNavStack } from "./navStack";
import { linkMenuHandlers, urlMenu } from "../conversation/linkMenu";
import { RichText, type ThreadPlaces } from "./orchestratorRichText";
import { splitAttachments } from "../../model/escalationAttachments";
import { listenForLightboxes } from "../conversation/lightboxLayer";
import { ModeControl } from "./OrchestratorDelivery";
import { RequestButton } from "./OrchestratorRequest";
import { GitHubPill } from "./OrchestratorGitHub";
import { decisionOf, plainInline } from "../../model/escalationBrief";
import { popoverView } from "../../model/orchestratorView";
import { placeWords } from "../../model/runPlace";
import { causeWords } from "../../model/escalations";
import {
  initialTab,
  modelView,
  paneViewOn,
  tabOfView,
  taskView,
  useEntryState,
  useFollowModelView,
  useStackHistory,
} from "./orchestratorHistory";
import { DevhubLink } from "../conversation/DevhubLink";
import { base64Of } from "../conversation/FileEmbed";
import { isDevhubLink } from "../../model/devhubLink";
import { YES_REPLY } from "../../model/escalations";
import {
  NODE_WIDTH,
  planGraph,
  type GraphNode,
  type GraphNodeState,
} from "./planGraph";
import {
  focusAgentPane,
  focusBoard,
  useOrchestratorFocus,
} from "./orchestratorFocus";
import {
  memory,
  rememberTab,
  reportOrchestratorView,
  type BoardTab,
} from "./orchestratorMemory";

/** `45s`, `12m`, `3h`, `2d`. */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${String(seconds)}s`;
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m`;
  if (seconds < 172800) return `${String(Math.floor(seconds / 3600))}h`;
  return `${String(Math.floor(seconds / 86400))}d`;
}

/** The clock the ages are drawn against, ticking every half minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/** The first line of prose in a Markdown body, for a card's preview. */
export function preview(markdown: string): string {
  const prose = markdown
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/\$\$[\s\S]*?\$\$/gu, " ")
    .split("\n")
    // A heading names a section; the preview is what the section says.
    .filter((line) => !/^\s*#/u.test(line) && !/^\s*\|/u.test(line))
    .map((line) => line.replace(/^\s*(?:[-*>]|\d+\.)\s+/u, "").trim())
    .filter((line) => line.length > 0);
  return plainInline(prose[0] ?? "");
}

// --- the board ----------------------------------------------------------------

export { NAV_MS } from "./navStack";

/**
 * The left pane's three tabs. The questions are what opens by default (or
 * the tab last shown, `rememberedTab`), wherever they stand in the strip.
 */
export type { BoardTab } from "./orchestratorMemory";

/** The tabs, in their order on screen: the plan, the questions, the terminal. */
const TABS: readonly { readonly tab: BoardTab; readonly label: string }[] = [
  { tab: "graph", label: "グラフ" },
  { tab: "board", label: "質問" },
  { tab: "terminal", label: "ターミナル" },
];

export function OrchestratorBoard({
  snapshot,
}: {
  readonly snapshot: AppSnapshot;
}) {
  const { board, reportFailure, dispatch } = useAgents();
  // The board against the conversation: the model's share, or the drag's.
  const [dragShare, setDragShare] = useState<number | null>(null);
  const boardShare = dragShare ?? snapshot.boardShare ?? DEFAULT_BOARD_SHARE;
  const previewShare = useCallback((next: number) => {
    setDragShare(next);
    void devhub().previewLayout({ boardShare: next });
  }, []);
  const commitShare = useCallback(
    (next: number) => {
      setDragShare(next);
      void dispatch({ type: "resize_orchestrator_board", share: next }).finally(
        () => {
          setDragShare(null);
          void devhub().previewLayout({ boardShare: null });
        },
      );
    },
    [dispatch],
  );
  const [tab, setTab] = useState<BoardTab>(() => initialTab(snapshot));
  const section = useRef<HTMLElement>(null);
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  // The tab `toggle_workspace_agent` comes back to from the terminal.
  const lastPage = useRef<BoardTab>(tab === "terminal" ? "graph" : tab);
  const show = useCallback((next: BoardTab) => {
    if (next !== "terminal") lastPage.current = next;
    setTab(next);
    rememberTab(next);
    reportOrchestratorView();
  }, []);
  // A tab chosen is the same place, showing another page: the entry on
  // screen is written over (`orchestratorHistory.ts`). Main reads the
  // model's view, so the Terminal tab's view is laid over its body and the
  // keys go into it (`LayoutState.boardTerminal`).
  const choose = useCallback(
    (next: BoardTab) => {
      show(next);
      void dispatch({
        type: "show_orchestrator_view",
        view: paneViewOn(next),
        drawn: true,
      }).catch(() => undefined);
    },
    [show, dispatch],
  );
  // One tab stop; the arrows, Home and End move the choice and the focus,
  // as the mode control's segments do (`OrchestratorDelivery.tsx`).
  const onTabKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((one) => one.tab === tab);
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? TABS.length - 1
          : event.key === "ArrowRight"
            ? (index + 1) % TABS.length
            : event.key === "ArrowLeft"
              ? (index - 1 + TABS.length) % TABS.length
              : undefined;
    if (to === undefined) return;
    event.preventDefault();
    tabButtons.current[to]?.focus();
    if (to !== index) choose(TABS[to]!.tab);
  };
  // `Cmd+Q O` (`orchestratorFocus.ts`): the keys onto the board, back where
  // they were on it; or, asked for the other half, to the orchestrator's
  // pane from the board and from the pane to the board — the Terminal tab's
  // terminal while that is shown, chosen as its tab is, which is the keys
  // put in it (main's `BoardTerminalKeys`).
  const lastOnBoard = useRef<HTMLElement | null>(null);
  const shown = useRef({ tab, choose });
  shown.current = { tab, choose };
  const focusHalf = useCallback((half: OrchestratorFocusHalfWire) => {
    const board = section.current;
    if (board === null) return;
    // Cmd+Q Cmd+J (or what it is bound to): the terminal and back.
    if (half === "terminal") {
      shown.current.choose(
        shown.current.tab === "terminal" ? lastPage.current : "terminal",
      );
      return;
    }
    const onBoard = board.contains(document.activeElement);
    const to = half === "toggle" ? (onBoard ? "conversation" : "board") : half;
    if (to === "conversation") {
      focusAgentPane();
      return;
    }
    if (half === "toggle" && shown.current.tab === "terminal") {
      shown.current.choose("terminal");
      return;
    }
    focusBoard(board, lastOnBoard.current);
  }, []);
  useOrchestratorFocus(focusHalf);
  // Back, Forward, a link or a file sent to the Terminal tab: that tab,
  // which mounts on the model's view.
  useFollowModelView(snapshot, ({ view }) => {
    if (tabOfView(view) !== tab) show(tabOfView(view));
  });
  // Back on the screen: the title says what it came back to.
  useEffect(() => {
    reportOrchestratorView(true);
  }, []);
  // A picture opened large from the board goes over the conversation beside
  // it, which is a view of its own above this page's (`lightboxLayer.ts`).
  const failed = useRef(reportFailure);
  failed.current = reportFailure;
  useEffect(
    () =>
      listenForLightboxes((open) => {
        void devhub()
          .previewLayout({ agentsOverlay: open })
          .catch((error: unknown) => failed.current(error));
      }),
    [],
  );
  // The mouse's side buttons over the pane are the window's Back and
  // Forward (`historyButtons.ts`), which walk the pane's views too.
  return (
    <section
      ref={section}
      className="orchestrator-board"
      aria-label="Orchestrator board"
      style={
        {
          "--board-share": String(boardShare),
        } as CSSProperties
      }
      // Focusable from script only, so `Cmd+Q O` can put the keys on the
      // board itself when nothing on it had them.
      tabIndex={-1}
      onFocus={(event) => {
        lastOnBoard.current = event.target;
      }}
    >
      <header className="orchestrator-board-header">
        <div className="orchestrator-board-title">
          <div
            className="orchestrator-tabs"
            role="tablist"
            aria-label="Orchestrator"
            onKeyDown={onTabKey}
          >
            {TABS.map((one, index) => (
              <button
                key={one.tab}
                ref={(element) => {
                  tabButtons.current[index] = element;
                }}
                type="button"
                role="tab"
                id={`orchestrator-tab-${one.tab}`}
                className="orchestrator-tab"
                aria-selected={tab === one.tab}
                aria-controls={`orchestrator-panel-${one.tab}`}
                tabIndex={tab === one.tab ? 0 : -1}
                onClick={() => {
                  // The Terminal tab, even when it is the one shown: choosing
                  // it is the keys put in it, and the press on it (in the
                  // header) has just taken them out (main's `paneFocused`).
                  if (tab !== one.tab || one.tab === "terminal")
                    choose(one.tab);
                }}
              >
                {one.label}
              </button>
            ))}
          </div>
        </div>
        <div className="orchestrator-board-tools">
          <RequestButton
            onSend={(text) => devhub().sendOrchestratorRequest(text)}
          />
          {/* Always choosable: the mode is DevHub's, not the agent's, and
              Start turns an off one on. */}
          <ModeControl
            board={board}
            onChoose={(mode) => {
              void devhub().setOrchestratorMode(mode).catch(reportFailure);
            }}
          />
          <GitHubPill
            github={board.github}
            orchestratorAgentId={board.orchestratorAgentId}
          />
        </div>
      </header>
      {tab === "terminal" ? (
        <TerminalPage snapshot={snapshot} />
      ) : (
        <StackPage
          key={tab}
          page={tab}
          pane={section}
          snapshot={snapshot}
          workspaces={snapshot.workspaces}
        />
      )}
      <BoardDivider
        share={boardShare}
        board={section}
        onPreview={previewShare}
        onCommit={commitShare}
      />
    </section>
  );
}

/**
 * The seam between the board and the orchestrator's conversation: the
 * split's divider (`SplitDivider`'s look and keys) on the board's trailing
 * edge — the one strip the conversation's native view beside it does not
 * cover. Dragged, the conversation follows the pointer (main lays it out
 * from `previewLayout`); let go, the model keeps the share (state.json).
 * ←/→ step it 2%; a double click goes back to the default.
 */
function BoardDivider({
  share,
  board,
  onPreview,
  onCommit,
}: {
  readonly share: number;
  readonly board: RefObject<HTMLElement | null>;
  readonly onPreview: (share: number) => void;
  readonly onCommit: (share: number) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const preview = useRef(share);
  // Against the Agents area the board and the conversation share.
  const shareAt = (clientX: number): number | undefined => {
    const area = board.current?.parentElement?.getBoundingClientRect();
    if (area === undefined || area.width <= 0) return undefined;
    return clampBoardShare((clientX - area.left) / area.width);
  };
  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (dragging) onCommit(preview.current);
    setDragging(false);
  };
  return (
    <div
      className={`orchestrator-board-divider${dragging ? " is-dragging" : ""}`}
      role="separator"
      aria-label="Resize the board against the conversation"
      aria-orientation="vertical"
      aria-valuemin={Math.round(MIN_BOARD_SHARE * 100)}
      aria-valuemax={Math.round(MAX_BOARD_SHARE * 100)}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      title="Drag to resize; double-click for the default"
      onPointerDown={(event) => {
        preview.current = share;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        if (!dragging) return;
        const next = shareAt(event.clientX);
        if (next === undefined) return;
        preview.current = next;
        onPreview(next);
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onDoubleClick={() => {
        onCommit(DEFAULT_BOARD_SHARE);
      }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          onCommit(
            clampBoardShare(share + (event.key === "ArrowLeft" ? -0.02 : 0.02)),
          );
        }
      }}
    />
  );
}

/**
 * The Terminal tab's body: the hole main lays the Orchestrator row's
 * Workspace's terminal page into (`boardTerminalRect` in
 * `main/shell/windowLayout.ts`) — the same page, attached to the same `ws-`
 * tmux session, as that Workspace's editor area, so tmux control mode, the
 * Neovim GUI over its panes, `devhub <file>`, copy and links are all its
 * own. What is drawn here is only seen until that view is over it.
 */
function TerminalPage({ snapshot }: { readonly snapshot: AppSnapshot }) {
  const id = snapshot.orchestratorWorkspaceId;
  const workspace =
    id === undefined
      ? undefined
      : snapshot.workspaces.find((one) => one.id === id);
  return (
    <div
      className="orchestrator-stage orchestrator-terminal"
      role="tabpanel"
      id="orchestrator-panel-terminal"
      aria-labelledby="orchestrator-tab-terminal"
      data-workspace-id={workspace?.id}
    >
      <p className="orchestrator-lane-empty">
        {workspace === undefined
          ? "オーケストレータのフォルダを開いています…"
          : `${workspace.root} に接続しています…`}
      </p>
    </div>
  );
}

/** What on the questions page glides: each question. */
const QUESTION_PARTS = "[data-escalation-id], .orchestrator-lane-empty";

function questionPartKey(element: HTMLElement): string | undefined {
  const id = element.dataset["escalationId"];
  return id === undefined ? "empty" : `esc:${id}`;
}

/**
 * What a task's relative paths are relative to: its latest open agent's
 * workspace, else the orchestrator's folder — as main takes an escalation's
 * pictures in (`main/orchestrator/escalationFiles.ts`).
 */
export function taskBase(
  task: TaskWire,
  workspaces: AppSnapshot["workspaces"],
  orchestratorRoot: string | undefined,
): string | undefined {
  for (const agent of [...task.agents].reverse()) {
    const workspace = workspaces.find((one) =>
      one.agents.some((it) => it.id === agent.agentId),
    );
    if (workspace !== undefined) return workspace.root;
  }
  return orchestratorRoot;
}

/**
 * Where a task's file paths are looked for, on this Mac: each bound agent's
 * own folder and its Workspace's, the latest agent first, then `base` (the
 * orchestrator's folder when no agent has one); and the open Workspaces a
 * file found there opens in.
 */
export function taskPlaces(
  task: TaskWire,
  workspaces: AppSnapshot["workspaces"],
  base: string | undefined,
): ThreadPlaces {
  const local = workspaces.filter(
    (workspace) => workspace.location.kind === "local",
  );
  const bases: string[] = [];
  const add = (folder: string | undefined) => {
    if (folder !== undefined && folder !== "" && !bases.includes(folder))
      bases.push(folder);
  };
  for (const agent of [...task.agents].reverse()) {
    if (agent.machine === undefined || agent.machine === "local")
      add(agent.folder);
    add(
      local.find((one) => one.agents.some((it) => it.id === agent.agentId))
        ?.root,
    );
  }
  add(base);
  return {
    bases,
    workspaces: local.map((one) => ({ id: one.id, root: one.root })),
  };
}

/** The page under a task, as a view. */
const UNDER = {
  board: { kind: "board" },
  graph: { kind: "graph" },
} as const;

/**
 * The task the pane was left on, if it is still there to show: the model's
 * view when the snapshot has one (Back may have put the pane back on
 * another), else the pane's own memory. One done since it was left lands on
 * the board.
 */
function restoredTask(
  all: readonly TaskWire[],
  snapshot: AppSnapshot,
  page: "board" | "graph",
): TaskWire | undefined {
  const state = modelView(snapshot);
  if (state !== undefined) {
    if (state.view.kind !== "task" || tabOfView(state.view) !== page)
      return undefined;
    const id = state.view.id;
    const found = all.find((one) => one.id === id);
    if (found?.status === "done" && memory.task?.id === id && !memory.task.done)
      return undefined;
    return found;
  }
  const left = memory.task;
  if (left === undefined || left.from !== page) return undefined;
  const now = all.find((one) => one.id === left.id);
  if (now === undefined || (now.status === "done" && !left.done)) {
    memory.task = undefined;
    return undefined;
  }
  return now;
}

/** A Workspace the reading view offers to go to. */
export interface WorkspaceJump {
  readonly id: string;
  readonly label: string;
  /** The agent chip it is drawn after. */
  readonly afterAgent: string;
}

/**
 * The Workspaces a task's reading view offers to go to: each bound agent's,
 * open now or (for a stopped one) the open Workspace at its folder, once
 * each, after that agent's chip.
 */
export function taskWorkspaces(
  task: TaskWire,
  workspaces: AppSnapshot["workspaces"],
): readonly WorkspaceJump[] {
  const out: WorkspaceJump[] = [];
  const seen = new Set<string>();
  for (const agent of task.agents) {
    const workspace =
      workspaces.find((one) =>
        one.agents.some((it) => it.id === agent.agentId),
      ) ?? workspaces.find((one) => one.id === agent.workspaceId);
    if (workspace === undefined || seen.has(workspace.id)) continue;
    seen.add(workspace.id);
    out.push({
      id: workspace.id,
      label: workspace.label,
      afterAgent: agent.agentId,
    });
  }
  return out;
}

/** A task's open questions, oldest first. */
function openQuestions(task: TaskWire): readonly EscalationWire[] {
  return task.escalations.filter((one) => one.state === "open");
}

/**
 * A page with a task pushed over it: the questions (`board`) or the plan's
 * diagram (`graph`). Opening a question or a node pushes its task's view
 * (`TaskView`) — its question and composer, its agents to go to — as a
 * place in Back and Forward; its ‹, Esc or an answer sent goes back up to
 * the page it was opened from.
 */
function StackPage({
  page,
  pane,
  snapshot,
  workspaces,
}: {
  readonly page: "board" | "graph";
  readonly pane: RefObject<HTMLElement | null>;
  readonly snapshot: AppSnapshot;
  readonly workspaces: AppSnapshot["workspaces"];
}) {
  const { board, dispatch } = useAgents();
  const now = useNow();
  const under = useRef<HTMLDivElement>(null);
  const all = useMemo(
    () => [
      ...board.answer,
      ...board.inProgress,
      ...board.waiting,
      ...board.done,
    ],
    [board],
  );
  // Where the pane was left: that task, again — unless it has gone, or was
  // done since, and then the page.
  const [initial] = useState(() => restoredTask(all, snapshot, page));
  const stack = useNavStack<TaskWire>(
    pane,
    (task) =>
      under.current?.querySelector<HTMLElement>(
        `[data-task-id="${String(task.id)}"]`,
      ),
    initial,
  );
  const { nav, shown, restored, arrived } = stack;
  // Opened, closed and followed as places in Back and Forward.
  const {
    open: openTask,
    close,
    drop,
  } = useStackHistory<TaskWire>({
    stack,
    snapshot,
    dispatch,
    viewOf: (task) => taskView(task.id, page),
    under: UNDER[page],
    find: (view) =>
      view.kind === "task" && tabOfView(view) === page
        ? all.find((one) => one.id === view.id)
        : undefined,
  });
  // The model put the pane on a task that is not there to show: the page,
  // written over that entry.
  useEffect(() => {
    const said = modelView(snapshot)?.view;
    if (said?.kind === "task" && initial === undefined)
      void dispatch({
        type: "show_orchestrator_view",
        view: UNDER[page],
        drawn: true,
      }).catch(() => undefined);
    // Once, on mount, against the view it mounted on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The page's scroll, as each entry left it.
  useEntryState(snapshot.historyEntry, under);
  // The diagram's popover, a place in Back and Forward: opened as a
  // navigation; closed (Esc, a click outside, the node again, an answer
  // sent) as Back when Back leads to the diagram, else the entry written
  // over; Back and Forward put it as the entry had it.
  const [pop, setPop] = useState<string | undefined>(() => {
    const said = modelView(snapshot)?.view;
    return page === "graph" && said?.kind === "graph"
      ? said.popover
      : undefined;
  });
  useFollowModelView(snapshot, ({ view }) => {
    if (page === "graph" && view.kind === "graph") setPop(view.popover);
  });
  const openPop = useCallback(
    (ref: string) => {
      setPop(ref);
      void dispatch({
        type: "show_orchestrator_view",
        view: popoverView(ref),
        reason: "explicit",
        drawn: true,
      }).catch(() => undefined);
    },
    [dispatch],
  );
  const closePop = useCallback(() => {
    setPop(undefined);
    // Not drawn: Back may land on another popover, which the pane follows.
    void dispatch({ type: "leave_orchestrator_view" }).catch(() => undefined);
  }, [dispatch]);
  // The task on the page over, as it was when it was opened; the board's
  // own copy of it is read live. It stays through a pop, so the view
  // slides out with what it showed.
  const live =
    shown === undefined ? undefined : all.find((one) => one.id === shown.id);
  const open = live ?? shown;
  // A task that leaves the board while it is read closes; the entry it was
  // is written over with the page.
  useEffect(() => {
    if (nav === "push" && shown !== undefined && live === undefined) drop();
  }, [nav, shown, live, drop]);
  // What is open is what the pane comes back to.
  const openId = nav === "push" ? open?.id : undefined;
  const openDone = open?.status === "done";
  useEffect(() => {
    memory.task =
      openId === undefined
        ? undefined
        : { id: openId, done: openDone, from: page };
    reportOrchestratorView();
  }, [openId, openDone, page]);
  // Jumping to an agent is a deliberate move: a place in Back and Forward
  // at once, so prefix+h comes back here (`NavigationReason`).
  const focusAgent = useCallback(
    (agentId: string) => {
      void dispatch({
        type: "select_context",
        context: { kind: "agent", agentId },
        reason: "explicit",
      });
    },
    [dispatch],
  );
  // So is going to a Workspace's editor: prefix+h comes back here, to the
  // task that was open.
  const focusWorkspace = useCallback(
    (workspaceId: string) => {
      void dispatch({
        type: "select_context",
        context: { kind: "workspace", workspaceId },
        reason: "explicit",
      });
    },
    [dispatch],
  );
  // Enter on the questions, with nothing focused, opens the oldest. A
  // focused question (a button) opens itself, and a field or a link keeps
  // its own Enter.
  const reading = nav === "push";
  useEffect(() => {
    if (reading || page !== "board") return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.defaultPrevented ||
        !focusIsOurs(pane.current) ||
        ownsEnter(document.activeElement)
      )
        return;
      const top = board.answer[0];
      if (top === undefined) return;
      event.preventDefault();
      openTask(top);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [reading, page, board.answer, pane, openTask]);
  // Answered, and the task asks nothing more: back to the page, as Esc
  // goes, with focus on the next question — the one after this, else the
  // first left — or, with none left, where this one was. A task with
  // another open question stays, on that question.
  const answered = useCallback(
    (taskId: number) => {
      const task = all.find((one) => one.id === taskId);
      if (task !== undefined && openQuestions(task).length > 1) return;
      if (page !== "board") {
        close(task);
        return;
      }
      const rest = board.answer.filter((one) => one.id !== taskId);
      const at = board.answer.findIndex((one) => one.id === taskId);
      const next =
        rest.length === 0 ? task : (rest[Math.max(0, at)] ?? rest[0]);
      close(next);
    },
    [board.answer, all, close, page],
  );
  return (
    <div
      className="orchestrator-stage"
      data-nav={nav}
      data-arrived={arrived}
      data-restored={restored ? "true" : undefined}
      role="tabpanel"
      id={`orchestrator-panel-${page}`}
      aria-labelledby={`orchestrator-tab-${page}`}
    >
      <div
        ref={under}
        className={`orchestrator-layer ${page === "board" ? "orchestrator-questions" : "orchestrator-graph"}`}
        data-layer="under"
        inert={reading}
        aria-hidden={reading ? true : undefined}
      >
        {page === "board" ? (
          <QuestionList
            board={board}
            now={now}
            under={under}
            onOpen={openTask}
          />
        ) : (
          <>
            {board.plan.run === undefined ? null : (
              <p className="orchestrator-graph-run" data-run="">
                実行中 {board.plan.run.running.length}/{board.plan.run.limit}
                {(board.plan.run.stalled ?? []).length === 0
                  ? ""
                  : ` · 停滞 ${String(board.plan.run.stalled!.length)}`}
                {board.plan.run.queue.length === 0
                  ? ""
                  : ` · 待ち ${String(board.plan.run.queue.length)}`}
                {board.answer.length === 0
                  ? ""
                  : ` · 回答待ち ${String(board.answer.length)}`}
              </p>
            )}
            <PlanGraphView
              board={board}
              now={now}
              onOpen={openTask}
              onFocusAgent={focusAgent}
              workspaces={workspaces}
              pop={reading ? undefined : pop}
              onPop={openPop}
              onClosePop={closePop}
              entry={snapshot.historyEntry}
            />
          </>
        )}
      </div>
      {open === undefined ? null : (
        <TaskView
          key={open.id}
          task={open}
          now={now}
          leaving={!reading}
          base={taskBase(open, workspaces, board.start.root)}
          workspaces={workspaces}
          backTo={page === "graph" ? "グラフ" : "質問"}
          onBack={() => {
            close();
          }}
          onAnswered={answered}
          onFocusAgent={focusAgent}
          onFocusWorkspace={focusWorkspace}
        />
      )}
    </div>
  );
}

/** An element whose Enter is its own: a control, a field, a link. */
function ownsEnter(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    element.closest(
      'button, a[href], input, textarea, select, [contenteditable="true"], [role="button"], [role="tab"], [role="link"]',
    ) !== null
  );
}

/**
 * The 質問 page: every open question to the person, the oldest first, each
 * a button that opens its task's view — the question in full, its
 * composer. Nothing else: the work in progress is the orchestrator's, and
 * the diagram (グラフ) shows it.
 */
function QuestionList({
  board,
  now,
  under,
  onOpen,
}: {
  readonly board: OrchestratorBoardWire;
  readonly now: number;
  readonly under: RefObject<HTMLDivElement | null>;
  readonly onOpen: (task: TaskWire) => void;
}) {
  // In the plan order (`task order`): the one to answer first on top;
  // the oldest first among a task's own, and where no order is known.
  const questions = useMemo(() => {
    const order = board.plan.run?.order ?? [];
    const rank = (id: number) => {
      const at = order.indexOf(id);
      return at < 0 ? order.length : at;
    };
    return board.answer
      .flatMap((task) => openQuestions(task).map((one) => ({ task, one })))
      .sort(
        (a, b) =>
          rank(a.task.id) - rank(b.task.id) ||
          a.one.question.at - b.one.question.at,
      );
  }, [board.answer, board.plan.run]);
  // A question answered goes, the rest close up; a new one rises in.
  useGlide(under, QUESTION_PARTS, questionPartKey, questions);
  if (questions.length === 0)
    return (
      <p className="orchestrator-lane-empty">
        あなたへの質問はありません。オーケストレーターが聞くことがあると、ここに出ます。
      </p>
    );
  return (
    <ul className="orchestrator-cards" aria-label="あなたへの質問">
      {questions.map(({ task, one }) => {
        const picture = firstPicture(one);
        const irreversible = one.recommendation?.reversible === false;
        return (
          <li key={one.id}>
            <button
              type="button"
              className={`orchestrator-card orchestrator-question${picture === undefined ? "" : " has-picture"}`}
              data-task-id={task.id}
              data-escalation-id={one.id}
              data-irreversible={irreversible || undefined}
              onClick={() => {
                onOpen(task);
              }}
            >
              {picture === undefined ? null : <CardPicture path={picture} />}
              <span className="orchestrator-card-head">
                <span className="orchestrator-card-id">#{task.id}</span>
                <span className="orchestrator-card-title">{task.title}</span>
                <span className="orchestrator-card-age">
                  {span(now - one.question.at)}
                </span>
              </span>
              <span className="orchestrator-card-question">
                <span
                  className="orchestrator-card-question-mark"
                  aria-hidden="true"
                >
                  ?
                </span>
                <span className="orchestrator-card-question-text">
                  {decisionText(one.question.markdown) || one.title}
                </span>
              </span>
              <span className="orchestrator-card-meta">
                {irreversible ? (
                  <span className="orchestrator-chip is-irreversible">
                    元に戻せない
                  </span>
                ) : null}
                {one.recommendation === undefined ? null : (
                  <span
                    className="orchestrator-chip"
                    title={`「はい」で: ${one.recommendation.text}`}
                  >
                    推奨: {one.recommendation.option ?? one.recommendation.text}
                  </span>
                )}
                {one.question.options === undefined ? null : (
                  <span className="orchestrator-chip">
                    選択肢 {one.question.options.length}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const NODE_STATE_WORDS: Readonly<Record<GraphNodeState, string>> = {
  escalation: "回答待ち",
  working: "作業中",
  waiting: "待機",
  runnable: "実行可",
  gate: "ゲート",
};

/**
 * The グラフ page: the plan as a layered diagram (`planGraph.ts`) — the
 * roots on top, what depends on each below it, lines between. A task node
 * is a button that opens its task, as a question does; a gate is not a
 * place, and says who satisfies it.
 */
/** The flags a node has room for beside its state; the rest are a count. */
const FLAGS_SHOWN = 2;

/** One beat of a node's ripple awaiting an answer (orchestrator.css). */
const RIPPLE_MS = 2400;

/**
 * The delay that puts a node's ripple in step with the page's clock, taken
 * once when it starts awaiting an answer (its ripple starts then), so every
 * node awaiting one ripples together, whenever it began.
 */
function rippleDelay(delays: Map<string, string>, ref: string): string {
  let delay = delays.get(ref);
  if (delay === undefined) {
    delay = `${String(-Math.round(performance.now() % RIPPLE_MS))}ms`;
    delays.set(ref, delay);
  }
  return delay;
}

function PlanGraphView({
  board,
  now,
  onOpen,
  onFocusAgent,
  workspaces,
  pop,
  onPop,
  onClosePop,
  entry,
}: {
  readonly board: OrchestratorBoardWire;
  readonly now: number;
  readonly onOpen: (task: TaskWire) => void;
  /** A popover's agent pill: jump to it (a deliberate move). */
  readonly onFocusAgent: (agentId: string) => void;
  /** For a question's body: where its relative paths and pictures are. */
  readonly workspaces: AppSnapshot["workspaces"];
  /** The node whose popover is open over the diagram: one at a time. */
  readonly pop: string | undefined;
  /** Open a node's popover: a place in Back and Forward. */
  readonly onPop: (ref: string) => void;
  /** Its own close (Esc, a click outside, the node again): as Back. */
  readonly onClosePop: () => void;
  /** The history entry on screen: the popover's scroll is kept per entry. */
  readonly entry: number | undefined;
}) {
  const graph = useMemo(() => planGraph(board), [board]);
  const ripples = useRef(new Map<string, string>());
  // The node pointed at or focused: its lines in and out are drawn out.
  const [lit, setLit] = useState<string | undefined>(undefined);
  const tasks = useMemo(
    () =>
      new Map(
        [...board.answer, ...board.inProgress, ...board.waiting].map((one) => [
          one.id,
          one,
        ]),
      ),
    [board],
  );
  const popNode = graph.nodes.find((one) => one.ref === pop);
  const nodesByRef = useMemo(
    () => new Map(graph.nodes.map((one) => [one.ref, one])),
    [graph],
  );
  const popTask =
    popNode?.taskId === undefined ? undefined : tasks.get(popNode.taskId);
  if (graph.nodes.length === 0)
    return (
      <p className="orchestrator-lane-empty">
        開いているタスクはありません。計画はここに図で出ます。
      </p>
    );
  return (
    <div
      className="orchestrator-graph-canvas"
      style={{ width: graph.width, height: graph.height }}
      data-lit={lit}
    >
      <svg
        className="orchestrator-graph-edges"
        width={graph.width}
        height={graph.height}
        aria-hidden="true"
      >
        <defs>
          <marker
            id="orchestrator-graph-arrow"
            viewBox="0 0 8 8"
            refX="4"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto"
          >
            <path d="M 0 1 L 7 4 L 0 7 z" />
          </marker>
        </defs>
        {graph.edges.map((edge) => (
          <path
            key={`${edge.from}>${edge.to}`}
            d={edge.path}
            markerEnd="url(#orchestrator-graph-arrow)"
            data-lit={
              lit === undefined
                ? undefined
                : lit === edge.from || lit === edge.to
                  ? "true"
                  : "false"
            }
          />
        ))}
      </svg>
      {graph.nodes.map((node) => {
        const flags = nodeFlags(node);
        const body = (
          <>
            <span className="orchestrator-node-head">
              <span className="orchestrator-node-id">{node.label}</span>
              <span className="orchestrator-node-state">
                {NODE_STATE_WORDS[node.state]}
              </span>
              {/* Two fit beside the state: the rest are a count, said
                  whole in the node's label and tooltip. */}
              {flags.slice(0, FLAGS_SHOWN).map((one) => (
                <span
                  key={one.word}
                  className="orchestrator-node-flag"
                  data-tone={one.tone}
                >
                  {one.word}
                </span>
              ))}
              {flags.length > FLAGS_SHOWN ? (
                <span
                  className="orchestrator-node-flag"
                  data-tone="quiet"
                  title={flags
                    .slice(FLAGS_SHOWN)
                    .map((one) => one.word)
                    .join("、")}
                >
                  +{flags.length - FLAGS_SHOWN}
                </span>
              ) : null}
            </span>
            <span className="orchestrator-node-title">{node.title}</span>
            {node.check === undefined ? (
              <span className="orchestrator-node-meta">
                {node.by === undefined ? "" : `by ${node.by}`}
                {node.by !== undefined && node.due !== undefined ? " · " : ""}
                {node.due === undefined
                  ? ""
                  : `${node.kind === "gate" ? "予定 " : ""}${clockText(node.due)} · ${dueWords(node.due, now)}`}
              </span>
            ) : (
              // DevHub cannot check it: when it was last checked, and the next.
              <span className="orchestrator-node-meta" data-check="">
                {checkWords(node.check, now)}
              </span>
            )}
          </>
        );
        const style = {
          left: node.x,
          top: node.y,
          ...(node.state === "escalation"
            ? { "--ripple-delay": rippleDelay(ripples.current, node.ref) }
            : {}),
        } as CSSProperties;
        if (node.state !== "escalation") ripples.current.delete(node.ref);
        // Pointed at or focused (the keyboard too): its lines drawn out.
        const light = {
          onMouseEnter: () => {
            setLit(node.ref);
          },
          onMouseLeave: () => {
            setLit((now) => (now === node.ref ? undefined : now));
          },
          onFocus: () => {
            setLit(node.ref);
          },
          onBlur: () => {
            setLit((now) => (now === node.ref ? undefined : now));
          },
        };
        const label = `${node.label} ${node.title}: ${[NODE_STATE_WORDS[node.state], ...flags.map((one) => one.word), ...(node.check === undefined ? [] : [checkWords(node.check, now)])].join("、")}`;
        const task =
          node.taskId === undefined ? undefined : tasks.get(node.taskId);
        // Every node opens its popover: the node again closes it.
        const toggle = () => {
          if (pop === node.ref) onClosePop();
          else onPop(node.ref);
        };
        return task === undefined ? (
          <div
            key={node.ref}
            className="orchestrator-node"
            data-state={node.state}
            data-stalled={node.stalled || undefined}
            data-risk={node.risk}
            style={style}
            // A gate is not a place to go: its details open over it.
            role="button"
            aria-haspopup="dialog"
            aria-expanded={pop === node.ref}
            aria-label={label}
            title={gateTooltip(node, now)}
            tabIndex={0}
            data-ref={node.ref}
            {...light}
            onClick={toggle}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                toggle();
              }
            }}
          >
            {body}
          </div>
        ) : (
          <button
            key={node.ref}
            type="button"
            className="orchestrator-node"
            data-task-id={task.id}
            data-state={node.state}
            data-stalled={node.stalled || undefined}
            data-risk={node.risk}
            data-unplaced={node.unplaced || undefined}
            style={style}
            aria-label={label}
            data-ref={node.ref}
            {...light}
            aria-haspopup="dialog"
            aria-expanded={pop === node.ref}
            onClick={toggle}
          >
            {body}
          </button>
        );
      })}
      {popNode === undefined ? null : (
        <GraphPopover
          key={popNode.ref}
          node={popNode}
          canvasWidth={graph.width}
          entry={entry}
          onClose={(focusNode) => {
            onClosePop();
            if (focusNode)
              document
                .querySelector<HTMLElement>(`[data-ref="${popNode.ref}"]`)
                ?.focus();
          }}
        >
          {popNode.kind === "gate" ? (
            <GateDetails
              gate={board.plan.gates.find((one) => one.ref === popNode.ref)}
              nodes={nodesByRef}
              onMove={onPop}
              now={now}
            />
          ) : popTask === undefined ? null : popNode.state === "escalation" &&
            openQuestions(popTask).length > 0 ? (
            <QuestionDetails
              task={popTask}
              node={popNode}
              nodes={nodesByRef}
              onMove={onPop}
              now={now}
              places={taskPlaces(
                popTask,
                workspaces,
                taskBase(popTask, workspaces, board.start.root),
              )}
              onOpen={() => {
                onOpen(popTask);
              }}
              onAnswered={onClosePop}
              onFocusAgent={onFocusAgent}
            />
          ) : (
            <TaskDetails
              task={popTask}
              node={popNode}
              nodes={nodesByRef}
              onMove={onPop}
              now={now}
              places={taskPlaces(
                popTask,
                workspaces,
                taskBase(popTask, workspaces, board.start.root),
              )}
              onOpen={() => {
                onOpen(popTask);
              }}
              onFocusAgent={onFocusAgent}
            />
          )}
        </GraphPopover>
      )}
    </div>
  );
}

/** Each popover's scroll, by history entry and node (`GraphPopover`). */
const popoverScroll = new Map<string, number>();

/**
 * A node's flags, as its card and its popover say them: stalled and late
 * are the danger's; behind and unplaced a warning; its run-queue place.
 */
function nodeFlags(
  node: GraphNode,
): readonly { readonly word: string; readonly tone: string }[] {
  return [
    ...(node.stalled ? [{ word: "停滞", tone: "danger" }] : []),
    ...(node.risk === undefined
      ? []
      : [
          {
            word: RISK_WORDS[node.risk],
            tone: node.risk === "behind" ? "warning" : "danger",
          },
        ]),
    ...(node.unplaced ? [{ word: "未配置", tone: "warning" }] : []),
    // A gate on its own PR or Issue holds nothing: said, so nobody waits.
    ...(node.voidGates === undefined
      ? []
      : [{ word: "自分待ちのゲートは無効", tone: "warning" }]),
    // Its place in the execution order, short (a running node's state
    // already says 作業中).
    ...(node.place === undefined || node.place.kind === "running"
      ? []
      : [{ word: placeWords(node.place, true)!, tone: "queue" }]),
  ];
}

/**
 * A node named in a popover (a gate's or a task's before and after): a
 * button that moves the popover to it when it is drawn, else its name.
 */
function NodeLinks({
  refs,
  nodes,
  onMove,
  fallback,
}: {
  readonly refs: readonly string[];
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly onMove: (ref: string) => void;
  /** A name for one not drawn (done work is not). */
  readonly fallback?: (ref: string) => string;
}) {
  return (
    <ul className="orchestrator-popover-nodes">
      {refs.map((ref) => {
        const node = nodes.get(ref);
        return (
          <li key={ref}>
            {node === undefined ? (
              <span>
                {fallback?.(ref) ?? ref.replace(/^g/u, "gate ")} (完了)
              </span>
            ) : (
              <button
                type="button"
                className="orchestrator-popover-node"
                data-move={ref}
                onClick={() => {
                  onMove(ref);
                }}
              >
                <span className="orchestrator-card-id">{node.label}</span>{" "}
                {node.title}
                <span className="orchestrator-popover-sub">
                  {" "}
                  {NODE_STATE_WORDS[node.state]}
                </span>
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A popover's width: wide enough to read a question's body, within the pane. */
const POPOVER_WIDTH = 600;

/**
 * A node's details over the diagram (a gate's, or the question a node
 * awaits): one at a time, anchored beside the node — right of it, or left
 * when there is no room — and scrolled inside when tall. Absolutely placed,
 * so nothing moves. Escape, a click outside or the node again closes it;
 * focus goes into it, and back to the node on Escape.
 */
function GraphPopover({
  node,
  canvasWidth,
  entry,
  onClose,
  children,
}: {
  readonly node: GraphNode;
  readonly canvasWidth: number;
  /** The history entry it is open at: its scroll is put back per entry. */
  readonly entry: number | undefined;
  readonly onClose: (focusNode: boolean) => void;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // What scrolls in it (the question's body, else the popover itself), as
  // the entry left it: Back and Forward put it back.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || entry === undefined) return undefined;
    const scroller =
      element.querySelector<HTMLElement>(".orchestrator-popover-scroll") ??
      element;
    const key = `${String(entry)} ${node.ref}`;
    const saved = popoverScroll.get(key);
    if (saved !== undefined) scroller.scrollTop = saved;
    const onScroll = () => {
      popoverScroll.set(key, scroller.scrollTop);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [entry, node.ref]);
  const right = node.x + NODE_WIDTH + 10;
  const [place, setPlace] = useState({
    left: right,
    top: node.y,
    width: POPOVER_WIDTH,
    maxHeight: 440,
  });
  useLayoutEffect(() => {
    const element = box.current;
    const pane = element?.closest<HTMLElement>(".orchestrator-graph");
    const canvas = element?.parentElement;
    if (!element || !pane || !canvas) return;
    // What the pane shows, in the diagram's own coordinates.
    const shown = pane.getBoundingClientRect();
    const origin = canvas.getBoundingClientRect();
    const view = {
      left: shown.left - origin.left + 8,
      right: shown.right - origin.left - 8,
      top: shown.top - origin.top + 8,
      bottom: shown.bottom - origin.top - 8,
    };
    const width = Math.max(
      Math.min(280, view.right - view.left),
      Math.min(POPOVER_WIDTH, view.right - view.left),
    );
    const maxHeight = Math.max(160, view.bottom - view.top);
    // Right of the node; else left of it; else over it, inside the view.
    const left =
      right + width <= view.right
        ? right
        : node.x - 10 - width >= view.left
          ? node.x - 10 - width
          : Math.max(view.left, view.right - width);
    // Measured at the size it is about to take, so its foot stays shown.
    element.style.width = `${width}px`;
    element.style.maxHeight = `${maxHeight}px`;
    const height = Math.min(element.offsetHeight, maxHeight);
    const top = Math.max(view.top, Math.min(node.y, view.bottom - height));
    setPlace({ left, top, width, maxHeight });
    element.querySelector<HTMLElement>("textarea, button, [tabindex]")?.focus({
      preventScroll: true,
    });
  }, [node.y, node.x, right, canvasWidth]);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target === null || box.current?.contains(target)) return;
      // The node itself toggles it: its own click closes it.
      if (
        target instanceof Element &&
        target.closest(`[data-ref="${node.ref}"]`) !== null
      )
        return;
      onClose(false);
    };
    document.addEventListener("mousedown", away);
    return () => {
      document.removeEventListener("mousedown", away);
    };
  }, [node.ref, onClose]);
  return (
    <div
      ref={box}
      className="orchestrator-graph-popover"
      role="dialog"
      aria-label={`${node.label} ${node.title}`}
      style={place}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        }
      }}
    >
      {children}
    </div>
  );
}

/** A GitHub reference in a gate's condition, as a link: `owner/repo#N`. */
function conditionLink(words: string): string | undefined {
  const match =
    /^(issue-closed|issue-reopened|pr-merged|pr-closed|pr-approved|checks-passed|checks-failed) ([\w.-]+\/[\w.-]+)#(\d+)$/u.exec(
      words,
    );
  if (match === null) return undefined;
  const kind = match[1]!.startsWith("issue") ? "issues" : "pull";
  return `https://github.com/${match[2]!}/${kind}/${match[3]!}`;
}

/**
 * A gate in full: its note, every condition uncut (`full`: a node's label
 * and a line cut a long `external:` or `cmd:`), who satisfies it, when,
 * its checks, what is before it and what it holds — each a way there.
 */
function GateDetails({
  gate,
  nodes,
  onMove,
  now,
}: {
  readonly gate: GateWire | undefined;
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly onMove: (ref: string) => void;
  readonly now: number;
}) {
  if (gate === undefined) return null;
  const links = gate.conditions
    .map((one) => conditionLink(one.words))
    .filter((one): one is string => one !== undefined);
  return (
    <div className="orchestrator-popover-body">
      <h3 className="orchestrator-popover-title">
        <span className="orchestrator-card-id">gate {gate.id}</span>
        <span className="orchestrator-popover-heading">
          {gate.conditions.map((one) => one.full).join(" / ")}
        </span>
        {gate.stalled === true ? (
          <span className="orchestrator-node-flag" data-tone="danger">
            停滞
          </span>
        ) : null}
      </h3>
      {gate.note === undefined ? null : (
        <p className="orchestrator-popover-note">{gate.note}</p>
      )}
      <dl className="orchestrator-popover-facts">
        <dt>待つもの</dt>
        <dd>
          <ul>
            {gate.conditions.map((one) => (
              <li key={one.words}>
                {one.full}{" "}
                <span className="orchestrator-popover-sub">{one.words}</span>
              </li>
            ))}
          </ul>
        </dd>
        <dt>満たす者</dt>
        <dd>{gate.by}</dd>
        {gate.expectAt === undefined ? null : (
          <>
            <dt>予定</dt>
            <dd>
              {clockText(gate.expectAt)} · {dueWords(gate.expectAt, now)}
              {gate.stalled === true ? " (過ぎた)" : ""}
            </dd>
          </>
        )}
        {gate.check === undefined ? null : (
          <>
            <dt>確認</dt>
            <dd>
              {gate.check.lastAt === undefined
                ? "まだ一度もない"
                : `${clockText(gate.check.lastAt)}${gate.check.lastNote === undefined ? "" : `「${gate.check.lastNote}」`}`}
              {gate.check.nextAt === undefined
                ? ""
                : ` → 次 ${clockText(gate.check.nextAt)}`}
            </dd>
          </>
        )}
        {gate.after.length === 0 ? null : (
          <>
            <dt>前</dt>
            <dd>
              <NodeLinks refs={gate.after} nodes={nodes} onMove={onMove} />
            </dd>
          </>
        )}
        <dt>待っているもの</dt>
        <dd>
          {gate.before.length === 0 ? (
            "なし"
          ) : (
            <NodeLinks refs={gate.before} nodes={nodes} onMove={onMove} />
          )}
        </dd>
      </dl>
      {links.length === 0 ? null : (
        <div className="orchestrator-reading-refs">
          {links.map((link) => (
            <LinkChip key={link} link={link} label={undefined} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Where a task stands, in a word: 実行中, 次, 待ち N, or its state. */
function taskPlaceWords(task: TaskWire, node: GraphNode): string {
  return placeWords(task.plan.place) ?? NODE_STATE_WORDS[node.state];
}

/**
 * A task's facts, as its popover says them in full: where it stands, its
 * deadline, its memo, its agents (the contact first), its links — Issues
 * and pull requests on rows of their own, the rest as chips — what is
 * before and after it (each a way there), and its recent history.
 */
function TaskFacts({
  task,
  node,
  nodes,
  onMove,
  now,
  places,
  onFocusAgent,
  contact,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly onMove: (ref: string) => void;
  readonly now: number;
  readonly places: ThreadPlaces;
  readonly onFocusAgent: (agentId: string) => void;
  /** An open question's agent: its pill first. */
  readonly contact?: string;
}) {
  const due = deadlineOf(task);
  const agents = [
    ...task.agents.filter((one) => one.agentId === contact),
    ...task.agents.filter((one) => one.agentId !== contact),
  ];
  const rows = new Set([
    ...(task.pulls ?? []).map((one) => one.url),
    ...(task.issues ?? []).map((one) => one.url),
  ]);
  const chips = task.links.filter((link) => !rows.has(link));
  const history = (task.metGates ?? []).slice(-5);
  const after = task.plan.after.map((one) => one.ref);
  const name = (ref: string) => {
    const one = task.plan.after.find((step) => step.ref === ref);
    return one?.title === undefined
      ? ref
      : `${ref.replace(/^t/u, "#")} ${one.title}`;
  };
  return (
    <>
      <dl className="orchestrator-popover-facts">
        <dt>状態</dt>
        <dd>
          {STATUS_LABEL[task.status]} · {taskPlaceWords(task, node)}
          {task.plan.estimate === undefined
            ? ""
            : ` · 見積 ${task.plan.estimate}`}
        </dd>
        {due === undefined ? null : (
          <>
            <dt>{task.plan.deadline === undefined ? "最遅完了" : "期限"}</dt>
            <dd>
              {clockText(due)} · {dueWords(due, now)}
              {task.plan.deadline !== undefined &&
              task.plan.latestFinish !== undefined &&
              task.plan.latestFinish.at !== task.plan.deadline.at
                ? ` (最遅完了 ${clockText(task.plan.latestFinish.at)})`
                : ""}
              {task.plan.risk === undefined
                ? ""
                : ` · ${RISK_WORDS[task.plan.risk as keyof typeof RISK_WORDS] ?? task.plan.risk}`}
            </dd>
          </>
        )}
        {task.needsAction === undefined ? null : (
          <>
            <dt>要対応</dt>
            <dd>{task.needsAction}</dd>
          </>
        )}
        {after.length === 0 ? null : (
          <>
            <dt>前</dt>
            <dd>
              <NodeLinks
                refs={after}
                nodes={nodes}
                onMove={onMove}
                fallback={name}
              />
            </dd>
          </>
        )}
        {task.plan.before.length === 0 ? null : (
          <>
            <dt>後</dt>
            <dd>
              <NodeLinks
                refs={task.plan.before}
                nodes={nodes}
                onMove={onMove}
              />
            </dd>
          </>
        )}
      </dl>
      {task.memo === undefined ? null : (
        <div className="orchestrator-memo" aria-label="Memo">
          <span className="orchestrator-task-label">メモ</span>
          <span className="orchestrator-entry-time">
            {span(now - task.memo.at)} ago
          </span>
          <div className="orchestrator-memo-text">
            <RichText
              source={task.memo.text}
              cwd={places.bases[0]}
              places={places}
            />
          </div>
        </div>
      )}
      {agents.length === 0 && chips.length === 0 ? null : (
        <div className="orchestrator-reading-refs">
          {agents.map((agent) => (
            <AgentPill
              key={agent.agentId}
              agent={agent}
              onFocusAgent={onFocusAgent}
            />
          ))}
          {chips.map((link) => (
            <LinkChip key={link} link={link} label={task.linkLabels?.[link]} />
          ))}
        </div>
      )}
      <ItemRows task={task} />
      {history.length === 0 ? null : (
        <p className="orchestrator-reading-met" aria-label="History">
          {history.map((one) => (
            <span key={`${String(one.gate)}-${String(one.at)}`}>
              {metWords(one)}
            </span>
          ))}
        </p>
      )}
    </>
  );
}

/** A met (or emptied) gate's record, as a line of a task's history. */
function metWords(one: NonNullable<TaskWire["metGates"]>[number]): string {
  const at = new Date(one.at).toLocaleString(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return one.emptied === true
    ? `gate ${String(one.gate)} ${one.words} 空になったので削除 (${at})`
    : `gate ${String(one.gate)} ${one.words} 満たされて削除 (${at}, ${one.how})`;
}

/** Any task over the diagram, in full: its facts, and 開く for its view. */
function TaskDetails({
  task,
  node,
  nodes,
  onMove,
  now,
  places,
  onOpen,
  onFocusAgent,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly onMove: (ref: string) => void;
  readonly now: number;
  readonly places: ThreadPlaces;
  readonly onOpen: () => void;
  readonly onFocusAgent: (agentId: string) => void;
}) {
  const flags = nodeFlags(node);
  return (
    <div className="orchestrator-popover-body">
      <h3 className="orchestrator-popover-title">
        <span className="orchestrator-card-id">#{task.id}</span>
        <span className="orchestrator-popover-heading">{task.title}</span>
      </h3>
      <p className="orchestrator-popover-flags">
        <span className="orchestrator-node-state">
          {NODE_STATE_WORDS[node.state]}
        </span>
        {flags.map((one) => (
          <span
            key={one.word}
            className="orchestrator-node-flag"
            data-tone={one.tone}
          >
            {one.word}
          </span>
        ))}
      </p>
      <TaskFacts
        task={task}
        node={node}
        nodes={nodes}
        onMove={onMove}
        now={now}
        places={places}
        onFocusAgent={onFocusAgent}
      />
      <button
        type="button"
        className="orchestrator-popover-open"
        onClick={onOpen}
      >
        開く — 全体の表示
      </button>
    </div>
  );
}

/**
 * The question a node awaits, in full and answerable where it is: its whole
 * body by the full view's renderer (every section, its pictures and links),
 * the contact agent and the pull requests, scrolled inside the popover;
 * the choices and the composer pinned under it, so it is answered after
 * reading; 開く for the full view.
 */
/**
 * The gates a question took off its task when it was asked: asking means
 * the situation changed, so the task waits on the answer, not on them.
 */
function ReleasedGates({
  escalation,
}: {
  readonly escalation: EscalationWire;
}) {
  const gates = escalation.gatesReleased ?? [];
  if (gates.length === 0) return null;
  return (
    <p className="orchestrator-released">
      このエスカレーションで外したゲート:{" "}
      {gates.map((gate, index) => (
        <span
          key={gate.id}
          title={gate.whole ? "計画から外した" : "このタスクの前から外した"}
        >
          {index === 0 ? "" : "、"}gate {gate.id} {gate.words}
        </span>
      ))}
    </p>
  );
}

/** What a question was raised in, as DevHub recorded it: a small line. */
function CauseLine({ escalation }: { readonly escalation: EscalationWire }) {
  if (escalation.cause === undefined) return null;
  return (
    <p
      className="orchestrator-cause"
      data-cause={escalation.cause.kinds.join(" ")}
    >
      起票のきっかけ: {causeWords(escalation.cause)}
    </p>
  );
}

/**
 * A task's agent, as a pill: open, it jumps to it; stopped with a session
 * to go on with (再開できる), it is resumed — `agent resume <id>`'s path, the
 * person's own act, never refused for the run queue — and jumped to once
 * back (再開中… meanwhile; a second click does nothing); a failure stays
 * put and is reported. `onGone` is told when it navigates away (a popover
 * closes then).
 */
function AgentPill({
  agent,
  onFocusAgent,
  onGone,
  children,
}: {
  readonly agent: TaskAgentWire;
  readonly onFocusAgent: (agentId: string) => void;
  readonly onGone?: () => void;
  readonly children?: ReactNode;
}) {
  const { reportFailure } = useAgents();
  const [resuming, setResuming] = useState(false);
  const busy = useRef(false);
  const can = agent.live || agent.resumable;
  return (
    <button
      type="button"
      className="orchestrator-chip is-agent is-link"
      disabled={!can}
      aria-busy={resuming || undefined}
      data-resuming={resuming || undefined}
      title={
        agent.live
          ? `Show ${agent.name} — talk to it directly`
          : agent.resumable
            ? `Resume ${agent.name} on its conversation, and show it`
            : `${agent.name} is stopped, with no conversation to go on with`
      }
      onClick={() => {
        if (agent.live) {
          onFocusAgent(agent.agentId);
          onGone?.();
          return;
        }
        if (!agent.resumable || busy.current) return;
        busy.current = true;
        setResuming(true);
        devhub()
          .resumeAgent(agent.agentId)
          .then(
            () => {
              // Main jumped to it once it was back.
              onGone?.();
            },
            (error: unknown) => {
              reportFailure(error);
            },
          )
          .finally(() => {
            busy.current = false;
            setResuming(false);
          });
      }}
    >
      {agent.status === undefined ? null : (
        <StatusMark status={agent.status as AgentStatus} unread={undefined} />
      )}
      {agent.name}
      {children}
      {agent.live ? null : (
        <span className="orchestrator-chip-sub">
          {resuming
            ? "再開中…"
            : agent.resumable
              ? "停止 · 再開できる"
              : "停止"}
        </span>
      )}
    </button>
  );
}

function QuestionDetails({
  task,
  node,
  nodes,
  onMove,
  now,
  places,
  onOpen,
  onAnswered,
  onFocusAgent,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly onMove: (ref: string) => void;
  readonly now: number;
  readonly places: ThreadPlaces;
  readonly onOpen: () => void;
  readonly onAnswered: () => void;
  /** An agent pill: jump to it (the popover stays its entry's). */
  readonly onFocusAgent: (agentId: string) => void;
}) {
  const question = openQuestions(task)[0];
  if (question === undefined) return null;
  const contact = task.agents.find((one) => one.agentId === question.agentId);
  const recommendation = question.recommendation;
  return (
    <div className="orchestrator-popover-question">
      <h3 className="orchestrator-popover-title">
        質問 #{question.id} {question.title}
        <span className="orchestrator-popover-sub">
          {span(now - question.question.at)} ago
        </span>
      </h3>
      <div
        className="orchestrator-popover-scroll conversation-selectable conversation-typeset"
        // The keys scroll it (its body is long), as the full view's do.
        tabIndex={0}
        aria-label={`質問 #${String(question.id)} の本文`}
      >
        {recommendation === undefined ? null : (
          <p className="orchestrator-popover-recommend">
            推奨: {recommendation.text}
            {recommendation.reversible ? (
              <span className="orchestrator-popover-sub"> · 元に戻せる</span>
            ) : (
              <span className="orchestrator-chip is-irreversible">
                {" "}
                元に戻せない
              </span>
            )}
          </p>
        )}
        {contact === undefined && question.links.length === 0 ? null : (
          <div className="orchestrator-reading-refs">
            {contact === undefined ? null : (
              <AgentPill agent={contact} onFocusAgent={onFocusAgent} />
            )}
            {question.links.map((link) => (
              <LinkChip
                key={link}
                link={link}
                label={question.linkLabels?.[link]}
              />
            ))}
          </div>
        )}
        <ItemRows task={task} />
        <ReleasedGates escalation={question} />
        <CauseLine escalation={question} />
        <div className="orchestrator-entry-body">
          <QuestionBody markdown={question.question.markdown} places={places} />
        </div>
        {/* The task's own facts, as any task's popover has them. */}
        <details className="orchestrator-popover-task">
          <summary>タスク #{task.id} の詳細</summary>
          <TaskFacts
            task={task}
            node={node}
            nodes={nodes}
            onMove={onMove}
            now={now}
            places={places}
            onFocusAgent={onFocusAgent}
            {...(question.agentId === undefined
              ? {}
              : { contact: question.agentId })}
          />
        </details>
      </div>
      <div className="orchestrator-popover-answer">
        <AnswerComposer escalation={question} onAnswered={onAnswered} />
        <button
          type="button"
          className="orchestrator-popover-open"
          onClick={onOpen}
        >
          開く — 全体の表示
        </button>
      </div>
    </div>
  );
}

/** A time on a node: `15:00` within the day, `11/12 15:00` beyond. */
function shortClock(at: number, now: number): string {
  if (Math.abs(at - now) >= 20 * 3_600_000) return clockText(at);
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** A checked gate's meta line: `確認 10:12 → 次 10:42`. */
export function checkWords(
  check: NonNullable<GraphNode["check"]>,
  now: number,
): string {
  const last =
    check.lastAt === undefined
      ? "未確認"
      : `確認 ${shortClock(check.lastAt, now)}`;
  const next =
    check.nextAt === undefined
      ? ""
      : check.nextAt <= now
        ? " → 次 確認待ち"
        : ` → 次 ${shortClock(check.nextAt, now)}`;
  return `${last}${next}`;
}

/** A gate's whole say, on hover: who, when expected, its checks. */
function gateTooltip(node: GraphNode, now: number): string | undefined {
  if (node.kind !== "gate") return undefined;
  return [
    node.title,
    ...(node.by === undefined ? [] : [`by ${node.by}`]),
    ...(node.due === undefined
      ? []
      : [`予定 ${clockText(node.due)} (${dueWords(node.due, now)})`]),
    ...(node.check === undefined
      ? []
      : [
          node.check.lastAt === undefined
            ? "まだ確認していない"
            : `前回の確認 ${clockText(node.check.lastAt)}${node.check.lastNote === undefined ? "" : `「${node.check.lastNote}」`}`,
          ...(node.check.nextAt === undefined
            ? []
            : [`次の確認 ${clockText(node.check.nextAt)}`]),
        ]),
  ].join("\n");
}

/** `11/12 15:00`, in this Mac's time zone. */
function clockText(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getMonth() + 1)}/${String(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** How far off a time is: `あと 3日`, `あと 5h`, `あと 20m`, `時刻を過ぎました`. */
export function dueWords(dueAt: number, now: number): string {
  const ms = dueAt - now;
  if (ms <= 0) return "時刻を過ぎました";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `あと ${String(minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `あと ${String(hours)}h`;
  return `あと ${String(Math.round(hours / 24))}日`;
}

// --- one task -------------------------------------------------------------------

const STATUS_LABEL: Record<TaskWire["status"], string> = {
  answer: "回答待ち",
  in_progress: "処理中",
  waiting: "待機",
  done: "完了",
};

function TaskView({
  task,
  now,
  leaving,
  onBack,
  backTo,
  base,
  workspaces,
  onAnswered,
  onFocusAgent,
  onFocusWorkspace,
}: {
  readonly task: TaskWire;
  readonly now: number;
  /** Going back to the board: drawn while it slides out, and not used. */
  readonly leaving: boolean;
  readonly onBack: () => void;
  /** The tab Back returns to, by its name: 質問 or グラフ. */
  readonly backTo: string;
  /** What its relative paths are relative to (`taskBase`). */
  readonly base: string | undefined;
  readonly workspaces: AppSnapshot["workspaces"];
  /** The person's answer went out. */
  readonly onAnswered: (taskId: number) => void;
  readonly onFocusAgent: (agentId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  // The same places across the board's revisions, so the thread's links are
  // not asked about again each time the snapshot or the task changes.
  const placesKey = JSON.stringify(taskPlaces(task, workspaces, base));
  const places = useMemo(
    () => JSON.parse(placesKey) as ThreadPlaces,
    [placesKey],
  );
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const jumps = taskWorkspaces(task, workspaces);
  const questions = openQuestions(task);
  // An open question names the one agent it is from and the answer is for:
  // that pill alone, so whom to talk to is not a guess among several.
  const contact = questions.find((one) => one.agentId !== undefined)?.agentId;
  const shownAgents =
    contact !== undefined && task.agents.some((one) => one.agentId === contact)
      ? task.agents.filter((one) => one.agentId === contact)
      : task.agents;
  // Issues and pull requests have rows of their own; the rest are chips.
  const rows = new Set([
    ...(task.pulls ?? []).map((one) => one.url),
    ...(task.issues ?? []).map((one) => one.url),
  ]);
  const otherLinks = task.links.filter((link) => !rows.has(link));
  const scrollKey = `task:${String(task.id)}`;
  const count = task.escalations.length;
  // Coming back to the same task, it is where it was left; a new question
  // since is read from the top, where the open questions are.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const left = placed.current ? undefined : memory.scroll.get(scrollKey);
    placed.current = true;
    element.scrollTop =
      left !== undefined && left.entries === count ? left.top : 0;
  }, [scrollKey, count]);
  // Opened: focus goes to the answer when one is asked for, else to the
  // view — and only from inside the board, never from elsewhere.
  useEffect(() => {
    const element = root.current;
    if (
      !focusIsOurs(element?.closest<HTMLElement>(".orchestrator-board") ?? null)
    )
      return;
    const target =
      questions.length > 0
        ? (element?.querySelector("textarea") ?? scroller.current)
        : scroller.current;
    target?.focus({ preventScroll: true });
    // Once, when the view opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      ref={root}
      className="orchestrator-reading orchestrator-layer"
      data-layer="over"
      inert={leaving}
      aria-hidden={leaving ? true : undefined}
      onKeyDown={(event) => {
        // Esc goes back; in a composer, only while nothing is written.
        if (
          event.key === "Escape" &&
          !(
            event.target instanceof HTMLTextAreaElement &&
            event.target.value !== ""
          )
        ) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <div className="orchestrator-reading-head">
        <button
          type="button"
          className="orchestrator-back"
          onClick={onBack}
          aria-label={`Back to ${backTo}`}
          title={`${backTo}に戻る (⎋)`}
        >
          <span aria-hidden="true">←</span> {backTo}
        </button>
        <div className="orchestrator-reading-title">
          <span className="orchestrator-card-id">#{task.id}</span>
          <h2>{task.title}</h2>
          {task.needsAction === undefined ? null : (
            <span
              className="orchestrator-needs-mark"
              title={`要対応: ${task.needsAction}`}
            >
              △ {task.needsAction}
            </span>
          )}
          <span className="orchestrator-state" data-state={task.status}>
            {STATUS_LABEL[task.status]}
          </span>
        </div>
        {task.metGates === undefined ? null : (
          <p className="orchestrator-reading-met">
            {task.metGates.slice(-3).map((one) => (
              <span key={`${String(one.gate)}-${String(one.at)}`}>
                {metWords(one)}
              </span>
            ))}
          </p>
        )}
        {task.status !== "done" && task.mayBeStale !== undefined ? (
          <p className="orchestrator-reading-stale">
            <span className="orchestrator-chip is-stale">古いかも</span>
            {task.mayBeStale.reasons.join("; ")}
            <span className="orchestrator-reading-stale-note">
              {" "}
              — DevHub が見たところ。オーケストレーターには task.maybe_done
              で伝えます
            </span>
          </p>
        ) : null}
        {shownAgents.length > 0 || otherLinks.length > 0 ? (
          <div className="orchestrator-reading-refs">
            {shownAgents.flatMap((agent) => [
              <AgentPill
                key={agent.agentId}
                agent={agent}
                onFocusAgent={onFocusAgent}
              >
                {agent.model === undefined ? null : (
                  <span
                    className="orchestrator-chip-sub"
                    title="The model it was given over its profile's own"
                  >
                    {agent.model}
                  </span>
                )}
              </AgentPill>,
              ...jumps
                .filter((jump) => jump.afterAgent === agent.agentId)
                .map((jump) => (
                  <WorkspaceButton
                    key={`ws-${jump.id}`}
                    jump={jump}
                    onFocusWorkspace={onFocusWorkspace}
                  />
                )),
            ])}
            {otherLinks.map((link) => (
              <LinkChip
                key={link}
                link={link}
                label={task.linkLabels?.[link]}
              />
            ))}
          </div>
        ) : null}
        <ItemRows task={task} />
      </div>
      <div
        className="orchestrator-thread conversation-selectable conversation-typeset"
        ref={scroller}
        tabIndex={-1}
        onScroll={(event) => {
          memory.scroll.set(scrollKey, {
            top: event.currentTarget.scrollTop,
            entries: count,
          });
        }}
        aria-label={`#${String(task.id)} ${task.title}`}
      >
        {task.plan.state === "waiting" ? (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">待機</span>
            {waitsOn(task)
              .map(
                (one) =>
                  `${one.short}${one.by === undefined ? "" : ` (${one.by})`}`,
              )
              .join(" / ")}
          </div>
        ) : null}
        {deadlineOf(task) === undefined || task.status === "done" ? null : (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">期限</span>
            {clockText(deadlineOf(task)!)} · {dueWords(deadlineOf(task)!, now)}
            {task.plan.deadline === undefined
              ? " (後ろのタスクの期限から)"
              : ""}
            {task.plan.risk === undefined
              ? ""
              : ` · ${RISK_WORDS[task.plan.risk]}`}
          </div>
        )}
        {task.memo === undefined ? null : (
          <div className="orchestrator-memo" aria-label="Memo">
            <span className="orchestrator-task-label">メモ</span>
            <span className="orchestrator-entry-time">
              {span(now - task.memo.at)} ago
            </span>
            <div className="orchestrator-memo-text">
              <RichText
                source={task.memo.text}
                cwd={places.bases[0]}
                places={places}
              />
            </div>
          </div>
        )}
        {task.request === undefined ? null : (
          <article className="orchestrator-entry" data-role="human">
            <div className="orchestrator-entry-byline">
              You · 依頼
              <span className="orchestrator-entry-time">
                {span(now - task.request.at)} ago
                {task.request.sentAt === undefined ? " · 送信待ち" : ""}
              </span>
            </div>
            <div className="orchestrator-entry-body">
              <RichText
                source={task.request.text}
                cwd={places.bases[0]}
                places={places}
              />
            </div>
          </article>
        )}
        {questions.map((one) => (
          <article
            key={one.id}
            className="orchestrator-entry orchestrator-question"
            data-role="orchestrator"
            data-escalation-id={one.id}
          >
            <div className="orchestrator-entry-byline">
              <span className="orchestrator-card-id">質問 #{one.id}</span>{" "}
              {one.title}
              <span className="orchestrator-entry-time">
                {span(now - one.question.at)} ago
              </span>
            </div>
            {one.links.length === 0 ? null : (
              <div className="orchestrator-reading-refs">
                {one.links.map((link) => (
                  <LinkChip
                    key={link}
                    link={link}
                    label={one.linkLabels?.[link]}
                  />
                ))}
              </div>
            )}
            <ReleasedGates escalation={one} />
            <CauseLine escalation={one} />
            <div className="orchestrator-entry-body">
              <QuestionBody markdown={one.question.markdown} places={places} />
            </div>
            <AnswerComposer escalation={one} onAnswered={onAnswered} />
          </article>
        ))}
        {task.done === undefined ? null : (
          <div className="orchestrator-closed-note">
            完了 {span(now - task.done.at)} ago
            {task.done.note === undefined ? "" : ` — ${task.done.note}`}
          </div>
        )}
        {questions.length === 0 && task.status !== "done" ? (
          <div className="orchestrator-closed-note">
            {task.status === "waiting"
              ? "前のタスクやゲートを待っています。それが済むと実行できるようになります。"
              : "処理中のタスクです。あなたに決めてほしいことがあれば、ここに質問が出ます。"}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A question's body: its Markdown by the conversation's renderer, and its
 * `## 添付` pictures as the conversation draws a message's attachments.
 */
function QuestionBody({
  markdown,
  places,
}: {
  readonly markdown: string;
  readonly places: ThreadPlaces;
}) {
  const { body, attachments } = useMemo(
    () => splitAttachments(markdown),
    [markdown],
  );
  return (
    <RichText
      source={body}
      cwd={places.bases[0]}
      places={places}
      attachments={attachments}
    />
  );
}

/** A link of a task or a question: a `devhub:` chip, or a URL with its label. */
const PULL_STATE_WORDS: Record<NonNullable<TaskPullWire["state"]>, string> = {
  open: "Open",
  draft: "Draft",
  merged: "Merged",
  closed: "Closed",
};

const CHECK_WORDS: Record<NonNullable<TaskPullWire["checks"]>, string> = {
  passing: "CI 成功",
  failing: "CI 失敗",
  pending: "CI 実行中",
};

const ISSUE_REASON_WORDS: Record<
  NonNullable<TaskIssueWire["reason"]>,
  string
> = {
  completed: "完了",
  not_planned: "見送り",
  duplicate: "重複",
};

/**
 * A task's Issues and pull requests, each on a row of its own: the Issues
 * first — what the work is — then the pull requests that do it.
 */
function ItemRows({ task }: { readonly task: TaskWire }) {
  const issues = task.issues ?? [];
  const pulls = task.pulls ?? [];
  return (
    <>
      {issues.length === 0 ? null : (
        <ul className="orchestrator-pulls" aria-label="Issues">
          {issues.map((issue) => (
            <IssueRow key={issue.url} issue={issue} />
          ))}
        </ul>
      )}
      {pulls.length === 0 ? null : (
        <ul className="orchestrator-pulls" aria-label="Pull requests">
          {pulls.map((pull) => (
            <PullRow key={pull.url} pull={pull} />
          ))}
        </ul>
      )}
    </>
  );
}

/** A row's click, Enter and right-click menu: the item in the browser. */
function useItemMenu(url: string) {
  const { reportFailure } = useAgents();
  const bridge = devhub();
  return {
    open: () => {
      void bridge.openExternalUrl(url);
    },
    ...linkMenuHandlers(
      () =>
        urlMenu(url, {
          openExternalUrl: (link) => bridge.openExternalUrl(link),
          copyText: (text) => bridge.copyText(text),
        }),
      (request) => bridge.showContextMenu(request),
      reportFailure,
    ),
  };
}

/**
 * An Issue on a row of its own: repo#n, its title, its state (closed:
 * why, when GitHub says), its assignees, its lane on the Project.
 */
function IssueRow({ issue }: { readonly issue: TaskIssueWire }) {
  const menu = useItemMenu(issue.url);
  return (
    <li>
      <button
        type="button"
        className="orchestrator-pull"
        data-kind="issue"
        title={issue.url}
        onClick={menu.open}
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
      >
        <span className="orchestrator-pull-ref">
          {issue.repo}#{issue.number}
        </span>
        <span className="orchestrator-pull-title">{issue.title ?? ""}</span>
        {issue.state === undefined ? null : (
          <span
            className="orchestrator-pull-state"
            data-state={issue.state}
            data-reason={issue.reason}
          >
            {issue.state === "open"
              ? "Open"
              : `Closed${issue.reason === undefined ? "" : ` · ${ISSUE_REASON_WORDS[issue.reason]}`}`}
          </span>
        )}
        {(issue.lanes ?? []).map((lane) => (
          <span key={lane} className="orchestrator-pull-checks" data-lane="">
            {lane}
          </span>
        ))}
        {issue.assignees === undefined ? null : (
          <span className="orchestrator-pull-size" title="Assignees">
            {issue.assignees.map((one) => `@${one}`).join(" ")}
          </span>
        )}
      </button>
    </li>
  );
}

/** A pull request on a row of its own: repo#n, its title, state, CI, size. */
function PullRow({ pull }: { readonly pull: TaskPullWire }) {
  const { reportFailure } = useAgents();
  const bridge = devhub();
  const menu = linkMenuHandlers(
    () =>
      urlMenu(pull.url, {
        openExternalUrl: (url) => bridge.openExternalUrl(url),
        copyText: (text) => bridge.copyText(text),
      }),
    (request) => bridge.showContextMenu(request),
    reportFailure,
  );
  return (
    <li>
      <button
        type="button"
        className="orchestrator-pull"
        title={pull.url}
        onClick={() => {
          void bridge.openExternalUrl(pull.url);
        }}
        onContextMenu={menu.onContextMenu}
        onKeyDown={menu.onKeyDown}
      >
        <span className="orchestrator-pull-ref">
          {pull.repo}#{pull.number}
        </span>
        <span className="orchestrator-pull-title">{pull.title ?? ""}</span>
        {pull.state === undefined ? null : (
          <span className="orchestrator-pull-state" data-state={pull.state}>
            {PULL_STATE_WORDS[pull.state]}
          </span>
        )}
        {pull.checks === undefined ? null : (
          <span className="orchestrator-pull-checks" data-checks={pull.checks}>
            {CHECK_WORDS[pull.checks]}
          </span>
        )}
        {pull.additions === undefined || pull.deletions === undefined ? null : (
          <span className="orchestrator-pull-size">
            <span data-sign="+">+{pull.additions}</span>{" "}
            <span data-sign="-">−{pull.deletions}</span>
          </span>
        )}
      </button>
    </li>
  );
}

function LinkChip({
  link,
  label,
}: {
  readonly link: string;
  readonly label: string | undefined;
}) {
  const { reportFailure } = useAgents();
  if (isDevhubLink(link)) return <DevhubLink href={link} />;
  const bridge = devhub();
  // The conversation's link menu: Open in Browser, Copy Link (`linkMenu.ts`).
  const menu = linkMenuHandlers(
    () =>
      urlMenu(link, {
        openExternalUrl: (url) => bridge.openExternalUrl(url),
        copyText: (text) => bridge.copyText(text),
      }),
    (request) => bridge.showContextMenu(request),
    reportFailure,
  );
  return (
    <button
      type="button"
      className="orchestrator-chip is-link"
      title={link}
      onClick={() => {
        void bridge.openExternalUrl(link);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {label === undefined ? (
        linkLabel(link)
      ) : (
        <>
          {label}
          <span className="orchestrator-chip-sub">{linkLabel(link)}</span>
        </>
      )}
    </button>
  );
}

/** A folder, as the Workspace picker draws one. */
function FolderGlyph() {
  return (
    <svg
      className="orchestrator-folder-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M1.8 4.2a1 1 0 0 1 1-1h3l1.4 1.6h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9.4a1 1 0 0 1-1-1z" />
    </svg>
  );
}

/** Go to a Workspace's editor: the glyph and its name, nothing on hover. */
function WorkspaceButton({
  jump,
  onFocusWorkspace,
}: {
  readonly jump: WorkspaceJump;
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  return (
    <button
      type="button"
      className="orchestrator-chip is-link is-workspace"
      aria-label={`Workspace ${jump.label}`}
      onClick={() => {
        onFocusWorkspace(jump.id);
      }}
    >
      <FolderGlyph />
      {jump.label}
    </button>
  );
}

/**
 * What the card says of the question: the decision it asks for
 * (`## 決めてほしいこと`, `model/escalationBrief.ts`), else its first line.
 */
function decisionText(markdown: string): string {
  return decisionOf(markdown) ?? preview(markdown);
}

/**
 * The first picture kept with the question — an `--attach`, or an image its
 * body named, both copied into its own folder when it was asked: the card's
 * thumbnail.
 */
export function firstPicture(escalation: EscalationWire): string | undefined {
  for (const match of escalation.question.markdown.matchAll(
    /!\[[^\]\n]*\]\(\s*<([^>\n]+)>/gu,
  )) {
    const path = match[1]!;
    if (/\/devhub\/escalations\/\d+\/[^/]+$/u.test(path)) return path;
  }
  return undefined;
}

/** A picture's bytes, read on this Mac, as a URL an <img> takes. */
function CardPicture({ path }: { readonly path: string }) {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    void devhub()
      .readEscalationEmbed(path)
      .then((file) => {
        if (gone || file === null) return;
        const type = file.mediaType.startsWith("image/")
          ? file.mediaType
          : path.toLowerCase().endsWith(".svg")
            ? "image/svg+xml"
            : "image/png";
        setUrl(`data:${type};base64,${base64Of(file.bytes)}`);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [path]);
  return (
    <span className="orchestrator-card-picture" aria-hidden="true">
      {url === undefined ? null : <img src={url} alt="" />}
    </span>
  );
}

function linkLabel(link: string): string {
  const github =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)/u.exec(
      link,
    );
  if (github !== null)
    return `${github[3] === "pull" ? "PR" : "Issue"} ${github[2]}#${github[4]}`;
  try {
    return new URL(link).hostname;
  } catch {
    return link;
  }
}

/**
 * The person's answer: free Markdown, with the question's options as quick
 * replies. ⌘Return sends, as in the conversation's composer. The field is
 * the box: Send sits beside it, and a press anywhere else in the composer
 * lands in it. The conversation's microphone sits beside Send
 * (`FieldDictation.tsx`): what is said goes in at the caret, to be read and
 * sent like anything typed.
 */
function AnswerComposer({
  escalation,
  onAnswered,
}: {
  readonly escalation: EscalationWire;
  /** The answer went out: its task's id. */
  readonly onAnswered: (taskId: number) => void;
}) {
  const { reportFailure } = useAgents();
  // The unsent answer is kept for the pane's return (`orchestratorMemory`).
  const [text, setTextState] = useState(
    () => memory.drafts.get(escalation.id) ?? "",
  );
  const setText = useCallback(
    (value: string | ((current: string) => string)) => {
      setTextState((current) => {
        const next = typeof value === "string" ? value : value(current);
        if (next === "") memory.drafts.delete(escalation.id);
        else memory.drafts.set(escalation.id, next);
        return next;
      });
    },
    [escalation.id],
  );
  const [sending, setSending] = useState(false);
  // Why the last send did not go; the draft stays, and so does the view.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  // The Agents page's dictation, as every conversation's composer has it.
  const voice = useMemo(() => devhub().voice as VoiceApi | undefined, []);
  const { dictation, language, cycleLanguage, onKey, onFieldFocus } =
    useFieldDictation({
      voice,
      reportFailure,
      field: input,
      text,
      setText,
    });
  // "Yes" takes the recommendation: its option, or a quick reply of its own.
  const recommended = escalation.recommendation;
  const options =
    escalation.state !== "open"
      ? []
      : recommended !== undefined && recommended.option === undefined
        ? [YES_REPLY, ...(escalation.question.options ?? [])]
        : (escalation.question.options ?? []);
  const send = useCallback(
    (words: string) => {
      if (words.trim() === "" || sending) return;
      setSending(true);
      setFailed(undefined);
      void devhub()
        .answerEscalation(escalation.id, words)
        .then(
          () => {
            setText("");
            onAnswered(escalation.taskId);
          },
          (error: unknown) => {
            setFailed(error instanceof Error ? error.message : String(error));
            reportFailure(error);
          },
        )
        .finally(() => {
          setSending(false);
        });
    },
    [
      escalation.id,
      escalation.taskId,
      reportFailure,
      sending,
      onAnswered,
      setText,
    ],
  );
  const keys = useMessageKeys(
    () => {
      send(text);
    },
    (event) => {
      // Esc that throws a recording away does not leave the view as well.
      onKey(event);
    },
  );
  // Grow with what is written, up to a third of the pane.
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${String(Math.min(field.scrollHeight, 220))}px`;
  }, [text]);
  return (
    <div
      className="orchestrator-composer conversation-composer"
      // The frame's padding and the gaps around the quick replies are the
      // field's: a press there writes, one on a quick reply or Send does not.
      onMouseDown={(event) => {
        pressFocusesField(event, input.current);
      }}
    >
      {/* The quick replies' row keeps its room while there are none, so a
          question with options arriving fills it instead of lifting the
          composer's top edge (docs/motion.md). */}
      <div
        className="orchestrator-options"
        aria-label={options.length > 0 ? "Quick replies" : undefined}
        data-empty={options.length === 0 || undefined}
      >
        {options.map((option) => (
          <button
            key={option}
            type="button"
            className="orchestrator-option"
            data-recommended={
              option === YES_REPLY ||
              option === recommended?.option ||
              undefined
            }
            title={
              option === YES_REPLY || option === recommended?.option
                ? `推奨: ${recommended?.text ?? ""}${recommended?.reversible === false ? " (元に戻せない)" : ""}`
                : undefined
            }
            disabled={sending}
            onClick={() => {
              send(option);
            }}
          >
            {option}
          </button>
        ))}
      </div>
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          The answer did not go out: {failed}
        </p>
      )}
      <div
        className="conversation-composer-box"
        data-dictating={dictation.analyser !== undefined || undefined}
      >
        {dictation.analyser !== undefined ? (
          <DictationWaveform analyser={dictation.analyser} />
        ) : null}
        <div className="conversation-composer-field">
          <textarea
            ref={input}
            className="conversation-composer-input"
            aria-label={`Your answer to #${String(escalation.id)}`}
            rows={2}
            value={text}
            placeholder={
              options.length > 0
                ? "Choose above, or write your answer…"
                : "Write your answer…"
            }
            onChange={(event) => {
              setText(event.target.value);
            }}
            onFocus={onFieldFocus}
            {...keys}
          />
          <DictationTentative dictation={dictation} />
        </div>
        <div className="conversation-composer-actions">
          {voice !== undefined ? (
            <DictationControls
              dictation={dictation}
              language={language}
              disabled={false}
              cycleLanguage={cycleLanguage}
            />
          ) : null}
          <button
            type="button"
            className="conversation-send"
            aria-label="Send answer"
            title={`Send (${SEND_KEY})`}
            disabled={text.trim() === "" || sending}
            onClick={() => {
              send(text);
            }}
          >
            <SendIcon />
          </button>
        </div>
      </div>
    </div>
  );
}

// --- no orchestrator yet --------------------------------------------------------

/** Where the orchestrator's pane goes while none is assigned. */
export function OrchestratorStart({
  board,
}: {
  readonly board: OrchestratorBoardWire;
}) {
  const { reportFailure } = useAgents();
  const [starting, setStarting] = useState(false);
  const { root, profile, presentation, problem } = board.start;
  return (
    <div className="orchestrator-start">
      <div className="orchestrator-start-card">
        <h2>No orchestrator is running</h2>
        <p>
          The orchestrator is an agent that coordinates the others with{" "}
          <code>devhub --tell</code> and raises escalations on the board for
          you. What it does is up to the skills in its folder.
        </p>
        <dl>
          <dt>Folder</dt>
          <dd>{root === undefined ? "not set" : <code>{root}</code>}</dd>
          <dt>Profile</dt>
          <dd>{profile ?? "the window's default"}</dd>
          <dt>Shown as</dt>
          <dd>
            {presentation === undefined
              ? "the profile's default"
              : presentation.toUpperCase()}
          </dd>
        </dl>
        {problem === undefined ? null : (
          <p className="orchestrator-start-problem">{problem}</p>
        )}
        <button
          type="button"
          className="mac-button default"
          disabled={problem !== undefined || starting}
          onClick={() => {
            setStarting(true);
            void devhub()
              .startOrchestrator()
              .catch(reportFailure)
              .finally(() => {
                setStarting(false);
              });
          }}
        >
          {starting ? "Starting…" : "Start Orchestrator"}
        </button>
      </div>
    </div>
  );
}

/** What a waiting task waits on: its predecessors not satisfied yet. */
function waitsOn(task: TaskWire): TaskWire["plan"]["after"] {
  return task.plan.after.filter((one) => !one.satisfied);
}

/** Its own deadline, else the latest finish derived from after it. */
function deadlineOf(task: TaskWire): number | undefined {
  if (task.status === "done") return undefined;
  return task.plan.deadline?.at ?? task.plan.latestFinish?.at;
}

const RISK_WORDS: Readonly<
  Record<NonNullable<TaskWire["plan"]["risk"]>, string>
> = {
  overdue: "期限超過",
  late: "間に合わない",
  behind: "遅れ気味",
  stalled: "停滞",
  scope_conflict: "範囲衝突",
};
