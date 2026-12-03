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
  createContext,
  memo,
  useCallback,
  useContext,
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
  LinkTarget,
  OrchestratorBoardWire,
  OrchestratorFocusHalfWire,
  RepositoryStatusWire,
  TaskAgentWire,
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
import { ItemRowsView, type ItemRowMenu } from "./ItemRow";
import {
  RefWords,
  Titled,
  gateItemRow,
  itemTitle,
  useBoardTitles,
  type TitledItem,
} from "./orchestratorTitles";
import { DictationWaveform } from "../conversation/DictationWaveform";
import {
  DictationControls,
  DictationTentative,
  useFieldDictation,
} from "../conversation/FieldDictation";
import type { VoiceApi } from "../../ipc/voice";
import { StatusMark } from "../components/sidebar/StatusMark";
import { useAgentsPart } from "./AgentsContext";
import { devhub } from "./client";
import { focusIsOurs, useNavStack } from "./navStack";
import { linkMenuHandlers, urlMenu } from "../conversation/linkMenu";
import { RichText, type ThreadPlaces } from "./orchestratorRichText";
import { splitAttachments } from "../../model/escalationAttachments";
import { usePopup } from "../popups";
import { withinLightbox } from "../conversation/Lightbox";
import { ModeControl } from "./OrchestratorDelivery";
import { InstructionButton, RequestButton } from "./OrchestratorRequest";
import { GitHubPill } from "./OrchestratorGitHub";
import { GraphSummary } from "./OrchestratorSummary";
import { popoverView } from "../../model/orchestratorView";
import {
  TASK_STATE_DISPLAY_WORDS,
  taskStateDisplayWords,
  workflowStepWords,
} from "../../model/taskState";
import { findUrls } from "../../model/urlText";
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
import { isDevhubLink } from "../../model/devhubLink";
import { escalationQuickReplies, YES_REPLY } from "../../model/escalations";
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

// --- the board ----------------------------------------------------------------

export { NAV_MS } from "./navStack";

/**
 * The left pane's two tabs. The diagram is what opens by default (or the
 * tab last shown, `rememberedTab`).
 */
export type { BoardTab } from "./orchestratorMemory";

/** The tabs, in their order on screen: the plan, the terminal, the Editor. */
const TABS: readonly { readonly tab: BoardTab; readonly label: string }[] = [
  { tab: "graph", label: "Graph" },
  { tab: "terminal", label: "Terminal" },
  { tab: "editor", label: "Editor" },
];

/** A tab main lays a page of its own over (the terminal's, the Editor's). */
const laidOver = (tab: BoardTab) => tab === "terminal" || tab === "editor";

export function OrchestratorBoard({
  snapshot,
}: {
  readonly snapshot: AppSnapshot;
}) {
  const board = useAgentsPart("board");
  const reportFailure = useAgentsPart("reportFailure");
  const dispatch = useAgentsPart("dispatch");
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
  // model's view, so the Terminal or Editor tab's view is laid over its body
  // and the keys go into it (`LayoutState.boardTerminal`, `boardEditor`).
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
    if (half === "toggle" && laidOver(shown.current.tab)) {
      shown.current.choose(shown.current.tab);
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
                  // The Terminal or Editor tab, even when it is the one
                  // shown: choosing it is the keys put in it, and the press
                  // on it (in the header) has just taken them out (main's
                  // `paneFocused`).
                  if (tab !== one.tab || laidOver(one.tab)) choose(one.tab);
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
      ) : tab === "editor" ? (
        <EditorPage snapshot={snapshot} />
      ) : (
        <StackPage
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
 * tmux session, as that Workspace's editor area, so tmux control mode,
 * copy and links are all its own. What is drawn here is only seen until that view is over it.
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
      // The Workspace's terminal page is laid over it (`popups.ts`).
      data-laid-over=""
      role="tabpanel"
      id="orchestrator-panel-terminal"
      aria-labelledby="orchestrator-tab-terminal"
      data-workspace-id={workspace?.id}
    >
      <p className="orchestrator-lane-empty">
        {workspace === undefined
          ? "Opening the orchestrator's folder…"
          : `${workspace.root} Connecting…`}
      </p>
    </div>
  );
}

/**
 * The Editor tab's body: the hole main lays the Orchestrator row's
 * Workspace's Editor page into (`boardEditor`, the Terminal tab's rectangle
 * in `main/shell/windowLayout.ts`) — the same page as that Workspace's
 * エディタ tab beside an Agent (`docs/editor.md`), so its buffers and windows
 * are one. A file of the orchestrator's folder opens here (`docs/orchestrator.md`).
 * What is drawn here is only seen until that view is over it.
 */
function EditorPage({ snapshot }: { readonly snapshot: AppSnapshot }) {
  const id = snapshot.orchestratorWorkspaceId;
  const workspace =
    id === undefined
      ? undefined
      : snapshot.workspaces.find((one) => one.id === id);
  return (
    <div
      className="orchestrator-stage orchestrator-terminal"
      // The Workspace's Editor page is laid over it (`popups.ts`).
      data-laid-over=""
      role="tabpanel"
      id="orchestrator-panel-editor"
      aria-labelledby="orchestrator-tab-editor"
      data-workspace-id={workspace?.id}
    >
      <p className="orchestrator-lane-empty">
        {workspace === undefined
          ? "Opening the orchestrator's folder…"
          : `${workspace.root} Opening the Editor…`}
      </p>
    </div>
  );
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
  const repository = [...(task.pulls ?? []), ...(task.issues ?? [])][0]?.repo;
  return {
    bases,
    workspaces: local.map((one) => ({ id: one.id, root: one.root })),
    ...(repository === undefined ? {} : { repository }),
  };
}

/**
 * Where a link in a task's page opens (`AppController.openLink`): the
 * task's Workspace, whether or not an Agent of it is open — that of
 * `prefer` (the question's own Agent), else of the one `%N` names
 * (`pickedAgentId`), else of the latest open, else of the latest bound —
 * stopped ones too, at the open Workspace main names at a stopped one's
 * folder; with no Agent in one, the one open Workspace of the
 * repository its Issues and pull requests are in. The Agent goes with it
 * when it is open there, to be shown beside. Nothing: the task has no
 * Workspace (or several of its repository), and its links open as any
 * link outside a task does.
 */
export function taskLinkTarget(
  task: TaskWire,
  workspaces: AppSnapshot["workspaces"],
  repositories: RepositoryStatusWire,
  prefer?: string,
): LinkTarget | undefined {
  const latest = [...task.agents].reverse();
  const order = [
    task.agents.find((one) => one.agentId === prefer),
    task.agents.find((one) => one.agentId === task.pickedAgentId),
    ...latest.filter((one) => one.live),
    ...latest,
  ];
  for (const agent of order) {
    if (agent === undefined) continue;
    const workspace = agentWorkspace(agent, workspaces);
    if (workspace !== undefined)
      return linkTarget(workspace.id, agent.live ? agent.agentId : undefined);
  }
  const repository = [
    ...(task.pulls ?? []),
    ...(task.issues ?? []),
  ][0]?.repo.toLowerCase();
  if (repository === undefined) return undefined;
  const open = new Set(workspaces.map((one) => one.id as string));
  const matches = repositories.workspaces.filter(
    (one) =>
      open.has(one.workspaceId) &&
      one.issueRepository !== undefined &&
      `${one.issueRepository.owner}/${one.issueRepository.repository}`.toLowerCase() ===
        repository,
  );
  // Several (worktrees of it): no one of them is the task's.
  return matches.length === 1
    ? linkTarget(matches[0]!.workspaceId, undefined)
    : undefined;
}

/** A bound agent's open Workspace: the one it is in, else at its folder. */
function agentWorkspace(
  agent: TaskAgentWire,
  workspaces: AppSnapshot["workspaces"],
): AppSnapshot["workspaces"][number] | undefined {
  return (
    workspaces.find((one) =>
      one.agents.some((it) => it.id === agent.agentId),
    ) ?? workspaces.find((one) => one.id === agent.workspaceId)
  );
}

/**
 * One object per target, so a `memo`ed thread (`RichText`) given the same
 * target from a new board is not drawn again for it.
 */
const linkTargets = new Map<string, LinkTarget>();
function linkTarget(
  workspaceId: string,
  agentId: string | undefined,
): LinkTarget {
  const key = `${workspaceId}\0${agentId ?? ""}`;
  let target = linkTargets.get(key);
  if (target === undefined) {
    target = agentId === undefined ? { workspaceId } : { workspaceId, agentId };
    linkTargets.set(key, target);
  }
  return target;
}

/** The open Workspaces a task's links are routed by (`taskLinkTarget`). */
const LinkWorkspaces = createContext<AppSnapshot["workspaces"] | undefined>(
  undefined,
);

/** A task's `taskLinkTarget`, for the Agent preferred. */
function useTaskLinks(
  task: TaskWire,
): (prefer?: string) => LinkTarget | undefined {
  const workspaces = useContext(LinkWorkspaces);
  if (workspaces === undefined)
    throw new Error("a task's links are drawn outside the board's pages");
  const repositories = useAgentsPart("repositoryStatus");
  return (prefer) => taskLinkTarget(task, workspaces, repositories, prefer);
}

/** The page under a task's page and a popover: the diagram. */
const UNDER = { kind: "graph" } as const;

/**
 * The task whose page the pane was left on, if it is still there to show:
 * the model's view when the snapshot has one (Back may have put the pane
 * back on another), else the pane's own memory. One done since it was left
 * lands on the diagram.
 */
function restoredTask(
  all: readonly TaskWire[],
  snapshot: AppSnapshot,
): TaskWire | undefined {
  const state = modelView(snapshot);
  if (state !== undefined) {
    if (state.view.kind !== "task") return undefined;
    const id = state.view.id;
    const found = all.find((one) => one.id === id);
    if (found?.status === "done" && memory.task?.id === id && !memory.task.done)
      return undefined;
    return found;
  }
  const left = memory.task;
  if (left === undefined) return undefined;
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
    const workspace = agentWorkspace(agent, workspaces);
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
  const open = task.escalations.filter((one) => one.state === "open");
  // A permission prompt stands beside the task's question and holds its
  // agent now: it comes first, where the popover answers.
  return [
    ...open.filter((one) => one.rule?.startsWith("permission ") === true),
    ...open.filter((one) => one.rule?.startsWith("permission ") !== true),
  ];
}

/**
 * The plan's diagram with a task's full page pushed over it: 開く in a
 * node's popover (or a `devhub:` link) pushes the task's view (`TaskView`)
 * — its questions and composers, its agents to go to — as a place in Back
 * and Forward; its ‹, Esc or an answer sent goes back up to the diagram
 * and the popover it was opened from.
 */
/**
 * `value` as long as it says the same. Each app snapshot is a new object
 * through and through, so the Workspaces read anew are a new array even
 * when nothing in them changed — and the diagram and the task page, drawn
 * again for that, are what made typing an answer stutter while agents ran.
 */
function useSameShape<T>(value: T): T {
  const kept = useRef({ value, key: JSON.stringify(value) });
  const key = JSON.stringify(value);
  if (kept.current.key !== key) kept.current = { value, key };
  return kept.current.value;
}

function StackPage({
  pane,
  snapshot,
  workspaces: drawnWorkspaces,
}: {
  readonly pane: RefObject<HTMLElement | null>;
  readonly snapshot: AppSnapshot;
  readonly workspaces: AppSnapshot["workspaces"];
}) {
  const board = useAgentsPart("board");
  const dispatch = useAgentsPart("dispatch");
  const workspaces = useSameShape(drawnWorkspaces);
  const now = useNow();
  const under = useRef<HTMLDivElement>(null);
  const all = useMemo(
    () => [...board.answer, ...board.inProgress, ...board.waiting],
    [board],
  );
  // Where the pane was left: that task, again — unless it has gone, or was
  // done since, and then the page.
  const [initial] = useState(() => restoredTask(all, snapshot));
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
    viewOf: (task) => taskView(task.id),
    under: UNDER,
    find: (view) =>
      view.kind === "task" ? all.find((one) => one.id === view.id) : undefined,
  });
  // The model put the pane on a task that is not there to show: the page,
  // written over that entry.
  useEffect(() => {
    const said = modelView(snapshot)?.view;
    if (said?.kind === "task" && initial === undefined)
      void dispatch({
        type: "show_orchestrator_view",
        view: UNDER,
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
    return said?.kind === "graph" ? said.popover : undefined;
  });
  // Where the popover has been in this opening: one at a time, so a move
  // replaces it, and this is the way back to what it replaced (its header's
  // Back). Closing is never a step through it.
  const [trail, setTrail] = useState<readonly string[]>([]);
  const popNow = useRef(pop);
  popNow.current = pop;
  useFollowModelView(snapshot, ({ view, arrived }) => {
    if (view.kind !== "graph") return;
    // A link moved the popover to another node: the one it left is behind.
    const left = popNow.current;
    setTrail((was) =>
      arrived === "open" &&
      left !== undefined &&
      view.popover !== undefined &&
      left !== view.popover
        ? [...was, left]
        : [],
    );
    setPop(view.popover);
  });
  // Every word the pane says about its popover is drawn already, so none
  // comes back as the model's order (`seq`): an answer that came back after
  // a newer word of the pane's would undo it. The one answer that is not
  // the pane's to know — Back may land on another popover — is read from
  // the outcome of the word that asked, and only while no newer word was
  // said.
  const said = useRef(0);
  const openPop = useCallback(
    (ref: string, follow = false) => {
      said.current += 1;
      // A node on the diagram starts over; a link inside the popover keeps
      // where it came from for Back.
      const left = popNow.current;
      setTrail((was) =>
        follow && left !== undefined && left !== ref ? [...was, left] : [],
      );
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
    said.current += 1;
    const mine = said.current;
    setTrail([]);
    setPop(undefined);
    void dispatch({ type: "leave_orchestrator_view", drawn: true })
      .then((outcome) => {
        const landed = outcome?.snapshot.orchestratorView?.view;
        if (mine === said.current && landed?.kind === "graph")
          setPop(landed.popover);
      })
      .catch(() => undefined);
  }, [dispatch]);
  // The popover's own Back: to the node it was moved from, written over.
  const backPop = useCallback(() => {
    const to = trail[trail.length - 1];
    if (to === undefined) return;
    said.current += 1;
    setTrail(trail.slice(0, -1));
    setPop(to);
    void dispatch({
      type: "show_orchestrator_view",
      view: popoverView(to),
      reason: "explicit",
      drawn: true,
    }).catch(() => undefined);
  }, [dispatch, trail]);
  // An answer sent from a popover closes it for good: the entry is written
  // over with the bare diagram. Closing as Back would land on the popover
  // before it, when this one was moved to from another, and open that.
  const closePopAnswered = useCallback(() => {
    said.current += 1;
    setTrail([]);
    setPop(undefined);
    void dispatch({
      type: "show_orchestrator_view",
      view: popoverView(undefined),
      drawn: true,
    }).catch(() => undefined);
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
      openId === undefined ? undefined : { id: openId, done: openDone };
    reportOrchestratorView();
  }, [openId, openDone]);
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
  const reading = nav === "push";
  const back = useCallback(() => {
    close();
  }, [close]);
  // Answered, and the task asks nothing more: back to the diagram, as Esc
  // goes. A task with another open question stays, on that question.
  // Read through a ref, so a board update does not make the open task
  // page draw again for a new callback.
  const allNow = useRef(all);
  allNow.current = all;
  const answered = useCallback(
    (taskId: number) => {
      const task = allNow.current.find((one) => one.id === taskId);
      if (task !== undefined && openQuestions(task).length > 1) return;
      close(task);
    },
    [close],
  );
  return (
    <LinkWorkspaces.Provider value={workspaces}>
      <div
        className="orchestrator-stage"
        data-nav={nav}
        data-arrived={arrived}
        data-restored={restored ? "true" : undefined}
        role="tabpanel"
        id="orchestrator-panel-graph"
        aria-labelledby="orchestrator-tab-graph"
      >
        <div
          ref={under}
          className="orchestrator-layer orchestrator-graph"
          data-layer="under"
          inert={reading}
          aria-hidden={reading ? true : undefined}
        >
          {
            <>
              <GraphSummary board={board} graph={under} />
              <PlanGraphView
                board={board}
                now={now}
                onOpen={openTask}
                onFocusAgent={focusAgent}
                onFocusWorkspace={focusWorkspace}
                workspaces={workspaces}
                pop={reading ? undefined : pop}
                onPop={openPop}
                backTo={trail[trail.length - 1]}
                onBackPop={backPop}
                onClosePop={closePop}
                onClosePopAnswered={closePopAnswered}
                entry={snapshot.historyEntry}
              />
            </>
          }
        </div>
        {open === undefined ? null : (
          <TaskView
            key={open.id}
            task={open}
            now={now}
            leaving={!reading}
            base={taskBase(open, workspaces, board.start.root)}
            workspaces={workspaces}
            backTo="Graph"
            onBack={back}
            onAnswered={answered}
            onFocusAgent={focusAgent}
            onFocusWorkspace={focusWorkspace}
          />
        )}
      </div>
    </LinkWorkspaces.Provider>
  );
}

/** A node's state in words: a task's by the one function, with its number. */
function nodeStateWords(node: {
  readonly state: GraphNodeState;
  readonly place?: TaskWire["plan"]["place"];
}): string {
  if (node.state === "gate") return "Gate";
  if (node.state === "none") return "";
  return node.place === undefined
    ? TASK_STATE_DISPLAY_WORDS[node.state]
    : taskStateDisplayWords(node.place);
}

/**
 * The グラフ page: the plan as a layered diagram (`planGraph.ts`) — the
 * roots on top, what depends on each below it, lines between. A task node
 * is a button that opens its task, as a question does; a gate is not a
 * place, and says who satisfies it.
 */
/** The flags a node has room for beside its state; the rest are a count. */
const FLAGS_SHOWN = 2;

/** The pin's word: the popover's first flag. */
const PIN_WORD = "Pinned";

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

/**
 * Drawn again only when what it shows changed: not for an app snapshot
 * that left the board and the Workspaces as they were.
 */
const PlanGraphView = memo(function PlanGraphView({
  board,
  now,
  onOpen,
  onFocusAgent,
  onFocusWorkspace,
  workspaces,
  pop,
  onPop,
  backTo,
  onBackPop,
  onClosePop,
  onClosePopAnswered,
  entry,
}: {
  readonly board: OrchestratorBoardWire;
  readonly now: number;
  readonly onOpen: (task: TaskWire) => void;
  /** A popover's agent pill: jump to it (a deliberate move). */
  readonly onFocusAgent: (agentId: string) => void;
  /** A task popover's Terminal: go to that Workspace's terminal. */
  readonly onFocusWorkspace: (workspaceId: string) => void;
  /** For a question's body: where its relative paths and pictures are. */
  readonly workspaces: AppSnapshot["workspaces"];
  /** The node whose popover is open over the diagram: one at a time. */
  readonly pop: string | undefined;
  /** Open a node's popover: a place in Back and Forward. */
  readonly onPop: (ref: string, follow?: boolean) => void;
  /** The node the popover was moved from, for its Back. */
  readonly backTo: string | undefined;
  readonly onBackPop: () => void;
  /** Its own close (Esc, a click outside, the node again): as Back. */
  readonly onClosePop: () => void;
  /** An answer sent from a popover: closed for good, not as Back. */
  readonly onClosePopAnswered: () => void;
  /** The history entry on screen: the popover's scroll is kept per entry. */
  readonly entry: number | undefined;
}) {
  const graph = useMemo(() => planGraph(board), [board]);
  // A link inside a popover moves it, and remembers where from.
  const follow = useCallback(
    (ref: string) => {
      onPop(ref, true);
    },
    [onPop],
  );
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
        No open tasks. The plan is drawn here as a diagram.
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
        const nodeTask =
          node.taskId === undefined ? undefined : tasks.get(node.taskId);
        const body = (
          <>
            <span className="orchestrator-node-head">
              <span className="orchestrator-node-id">{node.label}</span>
              {/* Its agents' work states, as the sidebar draws them: seen
                  here without opening it (the popover's pills jump). */}
              {(nodeTask?.agents ?? [])
                .filter((one) => one.live && one.status !== undefined)
                .map((one) => (
                  <span
                    key={one.agentId}
                    className="orchestrator-node-agent"
                    title={`${one.name}: ${one.status}`}
                  >
                    <StatusMark
                      status={one.status as AgentStatus}
                      unread={undefined}
                    />
                  </span>
                ))}
              <span className="orchestrator-node-state">
                {nodeStateWords(node)}
              </span>
              {/* Two beside the state, each cut with an ellipsis when the
                  width runs out (never hidden whole), then the rest as a
                  count that always shows; all said in the tooltips. */}
              {flags.slice(0, FLAGS_SHOWN).map((one) => (
                <span
                  key={one.word}
                  className="orchestrator-node-flag"
                  data-tone={one.tone}
                  title={one.word}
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
                  : `${node.kind === "gate" ? "Planned " : ""}${clockText(node.due)} · ${dueWords(node.due, now)}`}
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
          // A task's node is placed by its slot (below), a gate by itself.
          ...(node.taskId === undefined ? { left: node.x, top: node.y } : {}),
          ...(node.state === "answer"
            ? { "--ripple-delay": rippleDelay(ripples.current, node.ref) }
            : {}),
        } as CSSProperties;
        if (node.state !== "answer") ripples.current.delete(node.ref);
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
        const label = `${node.label} ${node.title}: ${[nodeStateWords(node), ...flags.map((one) => one.word), ...(node.check === undefined ? [] : [checkWords(node.check, now)])].join("、")}`;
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
          // A task's node and its pin, side by side in one place: a button
          // holds no other button. The pin shows when it is on, or while
          // the node is pointed at (as a close button does).
          <div
            key={node.ref}
            className="orchestrator-node-slot"
            data-pinned={node.pinned}
            style={{ left: node.x, top: node.y }}
          >
            <button
              type="button"
              className="orchestrator-node"
              data-task-id={task.id}
              data-state={node.state}
              data-stalled={node.stalled || undefined}
              data-risk={node.risk}
              data-unplaced={node.unplaced || undefined}
              data-pinned={node.pinned}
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
            <PinToggle task={task} className="orchestrator-node-pin" />
          </div>
        );
      })}
      {popNode === undefined ? null : (
        <GraphPopover
          key={popNode.ref}
          node={popNode}
          question={
            popNode.state === "answer" && popTask !== undefined
              ? openQuestions(popTask)[0]
              : undefined
          }
          canvasWidth={graph.width}
          entry={entry}
          back={
            backTo === undefined
              ? undefined
              : {
                  to: nodesByRef.get(backTo),
                  go: onBackPop,
                }
          }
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
              onMove={follow}
              now={now}
            />
          ) : popTask === undefined ? null : popNode.state === "answer" &&
            openQuestions(popTask).length > 0 ? (
            <QuestionDetails
              task={popTask}
              node={popNode}
              nodes={nodesByRef}
              onMove={follow}
              now={now}
              places={taskPlaces(
                popTask,
                workspaces,
                taskBase(popTask, workspaces, board.start.root),
              )}
              onOpen={() => {
                onOpen(popTask);
              }}
              onAnswered={onClosePopAnswered}
              onFocusAgent={onFocusAgent}
            />
          ) : (
            <TaskDetails
              task={popTask}
              node={popNode}
              nodes={nodesByRef}
              onMove={follow}
              now={now}
              onOpen={() => {
                onOpen(popTask);
              }}
              onFocusAgent={onFocusAgent}
              jumps={taskWorkspaces(popTask, workspaces)}
              onFocusWorkspace={onFocusWorkspace}
            />
          )}
        </GraphPopover>
      )}
    </div>
  );
});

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
    // A gate past its expected time (`gate_overdue` on the tasks it holds).
    ...(node.kind === "gate" && node.stalled
      ? [{ word: "Past due", tone: "danger" }]
      : []),
    ...(node.risk === undefined
      ? []
      : [
          {
            word: RISK_WORDS[node.risk],
            tone: node.risk === "behind" ? "warning" : "danger",
          },
        ]),
    ...(node.unplaced ? [{ word: "Unplaced", tone: "warning" }] : []),
    // A gate on its own PR or Issue holds nothing: said, so nobody waits.
    ...(node.voidGates === undefined
      ? []
      : [{ word: "A gate waiting on itself is invalid", tone: "warning" }]),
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
  readonly fallback?: (ref: string) => ReactNode;
}) {
  return (
    <ul className="orchestrator-popover-nodes">
      {refs.map((ref) => {
        const node = nodes.get(ref);
        return (
          <li key={ref}>
            {node === undefined ? (
              <span>
                {fallback?.(ref) ?? (
                  <span className="orchestrator-card-id">
                    {ref.replace(/^g/u, "gate ").replace(/^t/u, "%")}
                  </span>
                )}{" "}
                (done)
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
                <Titled title={node.title} id={node.label} />
                <span className="orchestrator-popover-sub">
                  {" "}
                  {nodeStateWords(node)}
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
/** Its least size: in an area smaller than this it fills the area. */
const POPOVER_MIN_WIDTH = 280;
const POPOVER_MIN_HEIGHT = 160;

/**
 * A node's details over the diagram (a gate's, or the question a node
 * awaits): one at a time, anchored beside the node — right of it, or left
 * when there is no room — and scrolled inside when tall. Absolutely placed,
 * so nothing moves. Escape, a click outside or the node again closes it;
 * focus goes into it, and back to the node on Escape.
 */
function GraphPopover({
  node,
  question,
  canvasWidth,
  entry,
  back,
  onClose,
  children,
}: {
  readonly node: GraphNode;
  readonly question: EscalationWire | undefined;
  readonly canvasWidth: number;
  /** Where the popover was moved from, when it was: its Back. */
  readonly back?: {
    readonly to: GraphNode | undefined;
    readonly go: () => void;
  };
  /** The history entry it is open at: its scroll is put back per entry. */
  readonly entry: number | undefined;
  readonly onClose: (focusNode: boolean) => void;
  readonly children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // Over every view laid over the board while it is open (`popups.ts`).
  usePopup();
  // Its scroll — the popover is the one thing in it that scrolls — as the
  // entry left it: Back and Forward put it back.
  useLayoutEffect(() => {
    const scroller = box.current;
    if (!scroller || entry === undefined) return undefined;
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
  /** Placed once: from then on a pane with no size is a page away. */
  const placed = useRef(false);
  /** Focus goes in once, when it opens: a later re-place must not take it. */
  const focused = useRef(false);
  const right = node.x + NODE_WIDTH + 10;
  const [place, setPlace] = useState<{
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly maxHeight: number;
    readonly height: number | undefined;
    /** The area is smaller than its least size: it fills the area. */
    readonly full: boolean;
  }>({
    left: right,
    top: node.y,
    width: POPOVER_WIDTH,
    maxHeight: 440,
    height: undefined,
    full: false,
  });
  useLayoutEffect(() => {
    const element = box.current;
    const pane = element?.closest<HTMLElement>(".orchestrator-graph");
    const canvas = element?.parentElement;
    if (!element || !pane || !canvas) return undefined;
    // Only the first placement takes focus. A board update that moves the
    // node or widens the canvas places it again: that must not pull focus
    // from the answer being typed (to the body or a pill, which a space presses).
    const takeFocus = (focus: boolean) => {
      if (!focus || focused.current) return;
      focused.current = true;
      // A question's body first (reading it, its keys scroll the popover),
      // else the first control.
      (
        element.querySelector<HTMLElement>(".orchestrator-popover-text") ??
        element.querySelector<HTMLElement>("textarea, button, [tabindex]")
      )?.focus({ preventScroll: true });
    };
    const lay = (focus: boolean) => {
      // What the pane shows, in the diagram's own coordinates.
      const shown = pane.getBoundingClientRect();
      // A pane not laid out (its page hidden, or not yet sized) shows nothing to
      // place by: measured now the popover would be a sliver, kept after the
      // page comes back. The pane's resize places it again.
      if (placed.current && (shown.width <= 16 || shown.height <= 16)) return;
      placed.current = true;
      const origin = canvas.getBoundingClientRect();
      // The counts bar is sticky at the pane's top (`GraphSummary`): what it
      // covers is not shown, so the popover is placed below it.
      const bar = pane.querySelector<HTMLElement>(
        ":scope > .orchestrator-summary",
      );
      const barFoot = bar
        ? Math.max(shown.top, bar.getBoundingClientRect().bottom)
        : shown.top;
      // The area left to it, edge to edge: what the pane shows under the bar,
      // without its scrollbar.
      const gutter = {
        x: Math.max(0, pane.offsetWidth - pane.clientWidth),
        y: Math.max(0, pane.offsetHeight - pane.clientHeight),
      };
      const area = {
        left: shown.left - origin.left,
        right: shown.right - origin.left - gutter.x,
        top: barFoot - origin.top,
        bottom: shown.bottom - origin.top - gutter.y,
      };
      const view = {
        left: area.left + 8,
        right: area.right - 8,
        top: area.top + 8,
        bottom: area.bottom - 8,
      };
      // Smaller than its least size: it fills the area instead, a panel of
      // its own that scrolls inside.
      if (
        view.right - view.left < POPOVER_MIN_WIDTH ||
        view.bottom - view.top < POPOVER_MIN_HEIGHT
      ) {
        const width = Math.max(0, area.right - area.left);
        const maxHeight = Math.max(0, area.bottom - area.top);
        setPlace({
          left: area.left,
          top: area.top,
          width,
          maxHeight,
          height: maxHeight,
          full: true,
        });
        takeFocus(focus);
        return;
      }
      const width = Math.max(
        POPOVER_MIN_WIDTH,
        Math.min(POPOVER_WIDTH, view.right - view.left),
      );
      const maxHeight = view.bottom - view.top;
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
      element.style.height = "";
      const height = Math.min(element.offsetHeight, maxHeight);
      const top = Math.max(view.top, Math.min(node.y, view.bottom - height));
      setPlace({ left, top, width, maxHeight, height: undefined, full: false });
      takeFocus(focus);
    };
    lay(true);
    // The pane gone and come back (another page, the window resized): the
    // popover is placed in what the pane shows now.
    const watch = new ResizeObserver(() => {
      lay(false);
    });
    watch.observe(pane);
    return () => {
      watch.disconnect();
    };
  }, [node.y, node.x, right, canvasWidth]);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target === null || box.current?.contains(target)) return;
      // A press in a picture opened large is the lightbox's own.
      if (withinLightbox(target)) return;
      // A node's own click decides: its own closes it, another's moves it
      // there. A press closing it first would be a second word to the model
      // for one gesture, whose answer comes back after the click and
      // closes the popover the click opened.
      if (target instanceof Element && target.closest("[data-ref]") !== null)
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
      aria-label={
        question === undefined
          ? `${node.label} ${node.title}`
          : `${node.label} ${node.title} · !${question.id} ${question.title}`
      }
      data-full={place.full || undefined}
      style={{
        left: place.left,
        top: place.top,
        width: place.width,
        maxHeight: place.maxHeight,
        height: place.height,
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        } else if (
          back !== undefined &&
          ((event.key === "ArrowLeft" && event.altKey) ||
            (event.key === "[" && event.metaKey))
        ) {
          event.preventDefault();
          event.stopPropagation();
          back.go();
        }
      }}
    >
      {back === undefined ? null : (
        <div className="orchestrator-popover-nav">
          <button
            type="button"
            className="orchestrator-popover-back"
            onClick={back.go}
            title="Back (Alt+Left)"
          >
            ‹ Back
            {back.to === undefined ? "" : ` to ${back.to.label}`}
          </button>
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * Words with every URL in them a link chip (`findUrls`, the conversation's
 * own detector): a gate's note, a met gate's record — 「Waiting forの対象とか
 * url にできるのはして」.
 */
function LinkedWords({ text }: { readonly text: string }) {
  const spans = findUrls(text);
  if (spans.length === 0) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start > at) parts.push(text.slice(at, span.start));
    parts.push(
      <LinkChip
        key={`${String(span.start)}`}
        link={span.href}
        label={span.text}
      />,
    );
    at = span.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

/** A gate's targets that open, as chips (`PlanNodeWire.urls`). */
function TargetChips({
  urls,
  target,
}: {
  readonly urls: readonly string[] | undefined;
  /** The task's Workspace, where they open (`taskLinkTarget`). */
  readonly target: LinkTarget | undefined;
}) {
  if (urls === undefined || urls.length === 0) return null;
  return (
    <>
      {" "}
      {urls.map((url) => (
        <LinkChip key={url} link={url} label={undefined} target={target} />
      ))}
    </>
  );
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
  const menuFor = useItemMenus();
  if (gate === undefined) return null;
  const rows = gate.conditions.flatMap((one) => {
    const row = one.item === undefined ? undefined : gateItemRow(one.item);
    return row === undefined ? [] : [row];
  });
  const rowUrls = new Set(rows.map(rowUrl));
  const links = [
    ...new Set(gate.conditions.flatMap((one) => one.urls ?? [])),
  ].filter((link) => !rowUrls.has(link));
  return (
    <div className="orchestrator-popover-body">
      <h3 className="orchestrator-popover-title">
        <span className="orchestrator-popover-heading">
          {gate.conditions.map(conditionHeading).join(" / ")}
        </span>
        <span className="orchestrator-card-id">gate {gate.id}</span>
        {gate.stalled === true ? (
          <span className="orchestrator-node-flag" data-tone="danger">
            Past due
          </span>
        ) : null}
      </h3>
      {gate.note === undefined ? null : (
        <p className="orchestrator-popover-note">
          <LinkedWords text={gate.note} />
        </p>
      )}
      <dl className="orchestrator-popover-facts">
        <dt>Waiting for</dt>
        <dd>
          <ul>
            {gate.conditions.map((one) => (
              <li key={one.words}>
                <LinkedWords text={one.full} />{" "}
                {one.item?.title === undefined ? null : (
                  <span className="orchestrator-gate-item-title">
                    「{one.item.title}」{" "}
                  </span>
                )}
                <span className="orchestrator-popover-sub">{one.words}</span>
              </li>
            ))}
          </ul>
        </dd>
        <dt>Satisfied by</dt>
        <dd>{gate.by}</dd>
        {gate.expectAt === undefined ? null : (
          <>
            <dt>Planned</dt>
            <dd>
              {clockText(gate.expectAt)} · {dueWords(gate.expectAt, now)}
              {gate.stalled === true ? " (passed)" : ""}
            </dd>
          </>
        )}
        {gate.check === undefined ? null : (
          <>
            <dt>Check</dt>
            <dd>
              {gate.check.lastAt === undefined
                ? "Never yet"
                : `${clockText(gate.check.lastAt)}${gate.check.lastNote === undefined ? "" : `「${gate.check.lastNote}」`}`}
              {gate.check.nextAt === undefined
                ? ""
                : ` → next ${clockText(gate.check.nextAt)}`}
            </dd>
          </>
        )}
        {gate.after.length === 0 ? null : (
          <>
            <dt>Before</dt>
            <dd>
              <NodeLinks refs={gate.after} nodes={nodes} onMove={onMove} />
            </dd>
          </>
        )}
        <dt>Waiting on</dt>
        <dd>
          {gate.before.length === 0 ? (
            "none"
          ) : (
            <NodeLinks refs={gate.before} nodes={nodes} onMove={onMove} />
          )}
        </dd>
      </dl>
      <ItemRowsView
        issues={rows.flatMap((one) =>
          one.kind === "issue" ? [one.issue] : [],
        )}
        pulls={rows.flatMap((one) => (one.kind === "pull" ? [one.pull] : []))}
        menuFor={menuFor}
      />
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

function rowUrl(row: TitledItem): string {
  return row.kind === "issue" ? row.issue.url : row.pull.url;
}

/** A condition as a gate's heading names it: its item by title when read. */
function conditionHeading(one: GateWire["conditions"][number]): string {
  return one.item?.title === undefined
    ? one.full
    : `${one.short}「${one.item.title}」`;
}

/**
 * A start given for the task, its agent not at work yet, for the popover:
 * what starts, and the prompt's start. Never whether it waits for a slot
 * (the queue is transparent; the header says how full the slots are).
 */
function queuedStartWords(start: NonNullable<TaskWire["queuedStart"]>): string {
  const verb =
    start.verb === "agent-new"
      ? "agent new"
      : start.verb === "issue-assign"
        ? "issue assign"
        : start.verb === "agent-send"
          ? "agent send"
          : "agent resume";
  return `${verb}${start.profile === undefined ? "" : ` (${start.profile})`}${start.prompt === undefined ? "" : `「${start.prompt}」`}`;
}

/**
 * A task's pin, on and off: pinned, its deliveries and its start go as in
 * full whatever the mode, past every cap, and count toward them.
 */
/**
 * The pin of a task: on a node a mark at its corner, in a popover a button
 * with words. Both turn it on and off the same way.
 */
function PinToggle({
  task,
  className,
}: {
  readonly task: TaskWire;
  readonly className: "orchestrator-node-pin" | "orchestrator-popover-pin";
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const pinned = task.pinned === true;
  const words = pinned ? "Pinned — unpin" : "Pin";
  return (
    <button
      type="button"
      className={className}
      aria-pressed={pinned}
      aria-label={words}
      title={`${words}: A pinned task gets its events and starts whatever the mode (Off / Saving) or the concurrency limit; it still counts toward the limit.`}
      onClick={() => {
        void devhub()
          .setOrchestratorTaskPinned(task.id, !pinned)
          .catch(reportFailure);
      }}
    >
      {className === "orchestrator-node-pin" ? <PinMark /> : words}
    </button>
  );
}

function PinMark() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
      <path
        d="M5 1h6v1.5l-1 1V7l2 2v1.5H8.75V15h-1.5v-4.5H4V9l2-2V3.5l-1-1Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * A task popover's head, the same in both kinds (a task, a question it
 * asks): the task's title and number, then one line of where it stands —
 * its state, the node's flags, its estimate, its workflow Step.
 */
function PopoverHead({
  task,
  node,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
}) {
  // The person's pin first: it is why this node runs past the caps.
  const flags = [
    ...(node.pinned === true ? [{ word: PIN_WORD, tone: "pinned" }] : []),
    ...nodeFlags(node),
  ];
  const step = workflowStepWords(task.workflow);
  return (
    <>
      <h3 className="orchestrator-popover-title">
        <span className="orchestrator-popover-heading">{task.title}</span>
        <span className="orchestrator-card-id">%{task.id}</span>
      </h3>
      <p className="orchestrator-popover-flags">
        <span className="orchestrator-node-state">{nodeStateWords(node)}</span>
        {flags.map((one) => (
          <span
            key={one.word}
            className="orchestrator-node-flag"
            data-tone={one.tone}
          >
            {one.word}
          </span>
        ))}
        {task.plan.estimate === undefined ? null : (
          <span className="orchestrator-popover-sub">
            estimate {task.plan.estimate}
          </span>
        )}
        {step === undefined ? null : (
          <span
            className="orchestrator-popover-step"
            data-anomaly={step.anomaly || undefined}
          >
            <span className="orchestrator-popover-sub">Step</span>{" "}
            <span
              className={step.anomaly ? "orchestrator-step-anomaly" : undefined}
            >
              {step.step}
            </span>{" "}
            <span className="orchestrator-popover-sub">{step.project}</span>
          </span>
        )}
      </p>
    </>
  );
}

/**
 * A task's facts, under its popover's head and (a question's popover) its
 * answer: a section of its own, secondary — its links (the chips, then its
 * Issues and pull requests on rows of their own, each once), its agents,
 * the router's passing, then the rest: pin, instruction, queue place,
 * deadline, what is before and after it (each a way there). What the head
 * or the question already shows is not said again (`shown`).
 */
function TaskFacts({
  task,
  nodes,
  onMove,
  now,
  onFocusAgent,
  contact,
  shown,
}: {
  readonly task: TaskWire;
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly onMove: (ref: string) => void;
  readonly now: number;
  readonly onFocusAgent: (agentId: string) => void;
  /** An open question's agent: where its links open. */
  readonly contact?: string;
  /** What the popover shows above already: an agent pill, link chips. */
  readonly shown?: {
    readonly agentId?: string;
    readonly links: readonly string[];
  };
}) {
  const links = useTaskLinks(task);
  const due = deadlineOf(task);
  const agents = task.agents.filter((one) => one.agentId !== shown?.agentId);
  const above = new Set([
    ...(task.pulls ?? []).map((one) => one.url),
    ...(task.issues ?? []).map((one) => one.url),
    ...(shown?.links ?? []),
  ]);
  const chips = task.links.filter((link) => !above.has(link));
  const after = task.plan.after.map((one) => one.ref);
  const name = (ref: string) => {
    const one = task.plan.after.find((step) => step.ref === ref);
    return <Titled title={one?.title} id={ref.replace(/^t/u, "%")} />;
  };
  return (
    <section
      className="orchestrator-popover-context"
      aria-label={`Task %${String(task.id)}`}
    >
      <ItemRows task={task} agentId={contact} />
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
            <LinkChip
              key={link}
              link={link}
              label={task.linkLabels?.[link]}
              target={links(contact)}
            />
          ))}
        </div>
      )}
      <PassedByRouter task={task} />
      <dl className="orchestrator-popover-facts">
        {task.done === undefined ? (
          <>
            <dt>Pin</dt>
            <dd>
              <PinToggle task={task} className="orchestrator-popover-pin" />
            </dd>
            <dt>Instruct</dt>
            <dd>
              <InstructionButton taskId={task.id} />
            </dd>
          </>
        ) : null}
        {task.queuedStart === undefined ? null : (
          <>
            <dt>Start</dt>
            <dd>{queuedStartWords(task.queuedStart)}</dd>
          </>
        )}
        {due === undefined ? null : (
          <>
            <dt>
              {task.plan.deadline === undefined ? "Latest finish" : "Due"}
            </dt>
            <dd>
              {clockText(due)} · {dueWords(due, now)}
              {task.plan.deadline !== undefined &&
              task.plan.latestFinish !== undefined &&
              task.plan.latestFinish.at !== task.plan.deadline.at
                ? ` (latest finish ${clockText(task.plan.latestFinish.at)})`
                : ""}
              {task.plan.risk === undefined
                ? ""
                : ` · ${RISK_WORDS[task.plan.risk as keyof typeof RISK_WORDS] ?? task.plan.risk}`}
            </dd>
          </>
        )}
        {task.needsAction === undefined ? null : (
          <>
            <dt>Needs action</dt>
            <dd>{task.needsAction}</dd>
          </>
        )}
        {after.length === 0 ? null : (
          <>
            <dt>Before</dt>
            <dd>
              <NodeLinks
                refs={after}
                nodes={nodes}
                onMove={onMove}
                fallback={name}
              />
              {task.plan.after.map((one) => (
                <TargetChips
                  key={one.ref}
                  urls={one.urls}
                  target={links(contact)}
                />
              ))}
            </dd>
          </>
        )}
        {task.plan.before.length === 0 ? null : (
          <>
            <dt>After</dt>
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
    </section>
  );
}

/**
 * Any task over the diagram, in full: its head, its facts, its Workspaces'
 * terminals to go to (`t` the first), and 開く for its view.
 */
function TaskDetails({
  task,
  node,
  nodes,
  onMove,
  now,
  onOpen,
  onFocusAgent,
  jumps,
  onFocusWorkspace,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
  readonly nodes: ReadonlyMap<string, GraphNode>;
  readonly onMove: (ref: string) => void;
  readonly now: number;
  readonly onOpen: () => void;
  readonly onFocusAgent: (agentId: string) => void;
  /** The Workspaces its agents work in (`taskWorkspaces`). */
  readonly jumps: readonly WorkspaceJump[];
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  const first = jumps[0];
  return (
    <div
      className="orchestrator-popover-body"
      onKeyDown={(event) => {
        // `t`: the first Workspace's terminal, from anywhere in the
        // popover but a field (it has none; a pill's own keys are Enter).
        if (
          event.key !== "t" ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          first === undefined ||
          (event.target instanceof HTMLElement &&
            event.target.closest("input, textarea, [contenteditable]") !== null)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        onFocusWorkspace(first.id);
      }}
    >
      <header className="orchestrator-popover-head">
        <PopoverHead task={task} node={node} />
      </header>
      <TaskFacts
        task={task}
        nodes={nodes}
        onMove={onMove}
        now={now}
        onFocusAgent={onFocusAgent}
      />
      <div className="orchestrator-popover-actions">
        {jumps.map((jump, index) => (
          <button
            key={jump.id}
            type="button"
            className="orchestrator-chip is-link is-workspace"
            aria-label={`Terminal of ${jump.label}${index === 0 ? " (t)" : ""}`}
            aria-keyshortcuts={index === 0 ? "t" : undefined}
            onClick={() => {
              onFocusWorkspace(jump.id);
            }}
          >
            <FolderGlyph />
            {jump.label}
            {index === 0 ? (
              <kbd className="orchestrator-chip-sub">t</kbd>
            ) : null}
          </button>
        ))}
        <button
          type="button"
          className="orchestrator-popover-open"
          onClick={onOpen}
        >
          Open — full view
        </button>
      </div>
    </div>
  );
}

/**
 * The gates a question took off its task when it was asked: asking means
 * the situation changed, so the task waits on the answer, not on them.
 */
function ReleasedGates({
  escalation,
  target,
}: {
  readonly escalation: EscalationWire;
  /** Its task's Workspace, where its gates' links open (`taskLinkTarget`). */
  readonly target: LinkTarget | undefined;
}) {
  const gates = escalation.gatesReleased ?? [];
  if (gates.length === 0) return null;
  return (
    <p className="orchestrator-released">
      Gates removed by this escalation:{" "}
      {gates.map((gate, index) => (
        <span
          key={gate.id}
          title={
            gate.whole
              ? "removed from the plan"
              : "removed from before this task"
          }
        >
          {index === 0 ? "" : "、"}
          <Titled title={gate.words} id={`gate ${String(gate.id)}`} />
          <TargetChips urls={gate.urls} target={target} />
        </span>
      ))}
    </p>
  );
}

/**
 * The questions a worker wrote that the router read and passed to the
 * person (`escalation release`): who passed them and why, so the person
 * sees the question was screened first.
 */
export function PassedByRouter({ task }: { readonly task: TaskWire }) {
  const passed = task.escalations.filter(
    (one) => one.screened !== undefined && one.state !== "withdrawn",
  );
  if (passed.length === 0) return null;
  return (
    <ul
      className="orchestrator-answered-for-you"
      aria-label="Questions the router passed to the person"
    >
      {passed.map((one) => (
        <li key={one.id} data-screened-by={one.screened!.by}>
          <strong>Passed to the person by the router</strong>: “{one.title}”{" "}
          <span className="orchestrator-card-id">%{one.id}</span>
          <br />
          Reason: {one.screened!.reason}
        </li>
      ))}
    </ul>
  );
}

/**
 * Its hourly re-check (docs/orchestrator.md "Re-checked every hour"): when
 * it was last confirmed still standing, an ask waiting, or the last ask left
 * unanswered — never dropped silently.
 */
function RecheckLine({ escalation }: { readonly escalation: EscalationWire }) {
  const recheck = escalation.recheck;
  if (recheck === undefined) return null;
  const parts: string[] = [];
  if (recheck.missedAt !== undefined)
    parts.push(
      `Not re-checked: the ask at ${clockText(recheck.missedAt)} went unanswered`,
    );
  if (recheck.checkedAt !== undefined)
    parts.push(`Checked still standing at ${clockText(recheck.checkedAt)}`);
  if (recheck.asked !== undefined)
    parts.push(`Re-check asked at ${clockText(recheck.asked.at)}`);
  if (parts.length === 0) return null;
  return (
    <p
      className="orchestrator-cause"
      data-recheck={recheck.missedAt === undefined ? "checked" : "missed"}
    >
      {parts.join(" · ")}
    </p>
  );
}

/** What a question was raised in, as DevHub recorded it: a small line. */
function CauseLine({ escalation }: { readonly escalation: EscalationWire }) {
  if (escalation.byDevhub === true)
    return (
      <p
        className="orchestrator-cause"
        data-cause="devhub"
        {...(escalation.rule === undefined ? {} : { title: escalation.rule })}
      >
        Filed by DevHub (rule
        {escalation.rule === undefined ? null : (
          <>
            : <RefWords text={escalation.rule} linked />
          </>
        )}
        )
      </p>
    );
  if (escalation.cause === undefined) return null;
  return (
    <p
      className="orchestrator-cause"
      data-cause={escalation.cause.kinds.join(" ")}
    >
      Filed because: <RefWords text={causeWords(escalation.cause)} linked />
    </p>
  );
}

/**
 * A task's agent, as a pill: open, it jumps to it; stopped with a session
 * to go on with (再開できる), it is resumed — `agent resume <id>`'s path, the
 * person's own act, never refused for the run queue — and jumped to once
 * back (Resuming… meanwhile; a second click does nothing); a failure stays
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
  const reportFailure = useAgentsPart("reportFailure");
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
            ? "Resuming…"
            : agent.resumable
              ? "Stopped · resumable"
              : "Stopped"}
        </span>
      )}
    </button>
  );
}

/** What a question is, in a word: what the person is asked for. */
function questionKind(question: EscalationWire): string {
  if (question.review === true) return "Review";
  if (question.secret === true) return "Secret";
  return "Question";
}

/**
 * The question a node awaits, in one popover that scrolls as one, in the
 * order it is decided in: the head — the task's (as any task popover's),
 * then the question's kind, title, who raised it and when, what DevHub
 * recorded about it; its whole body by the full view's renderer (every
 * section, its pictures and links); the choices and the composer, with
 * 開く for the full view; then the task's facts, secondary, each once.
 */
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
  const links = useTaskLinks(task);
  const question = openQuestions(task)[0];
  if (question === undefined) return null;
  const contact = task.agents.find((one) => one.agentId === question.agentId);
  const recommendation = question.recommendation;
  // Its links but its task's Issues and pull requests: those are rows of
  // the task's, below, once.
  const rows = new Set([
    ...(task.pulls ?? []).map((one) => one.url),
    ...(task.issues ?? []).map((one) => one.url),
  ]);
  const chips = question.links.filter((link) => !rows.has(link));
  // Who raised it: DevHub by a rule, a worker the router passed on, else
  // the orchestrator; the agent it is about is its pill.
  const raiser =
    question.byDevhub === true
      ? "DevHub"
      : question.screened !== undefined && contact !== undefined
        ? undefined
        : "Orchestrator";
  return (
    <div className="orchestrator-popover-body orchestrator-popover-question">
      <header className="orchestrator-popover-head">
        <PopoverHead task={task} node={node} />
        <div className="orchestrator-popover-ask">
          <h4 className="orchestrator-popover-title">
            <span
              className="orchestrator-popover-kind"
              data-kind={questionKind(question).toLowerCase()}
            >
              {questionKind(question)}
            </span>
            <span className="orchestrator-popover-heading">
              {question.title}
            </span>
            <span className="orchestrator-card-id">!{question.id}</span>
          </h4>
          <p className="orchestrator-popover-by">
            {raiser === undefined ? null : (
              <span className="orchestrator-popover-sub">
                Raised by {raiser}
              </span>
            )}
            {contact === undefined ? null : (
              <>
                <span className="orchestrator-popover-sub">
                  {raiser === undefined ? "Raised by" : "for"}
                </span>
                <AgentPill agent={contact} onFocusAgent={onFocusAgent} />
              </>
            )}
            <span className="orchestrator-popover-sub">
              {span(now - question.question.at)} ago
            </span>
          </p>
          <CauseLine escalation={question} />
          <RecheckLine escalation={question} />
        </div>
      </header>
      <div
        className="orchestrator-popover-text conversation-selectable conversation-typeset"
        // The keys go here first: reading it, they scroll the popover.
        tabIndex={0}
        aria-label={`!${String(question.id)} body`}
      >
        {recommendation === undefined ? null : (
          <p className="orchestrator-popover-recommend">
            Recommended: {recommendation.text}
            {recommendation.reversible ? (
              <span className="orchestrator-popover-sub"> · reversible</span>
            ) : (
              <span className="orchestrator-chip is-irreversible">
                {" "}
                irreversible
              </span>
            )}
          </p>
        )}
        <ReleasedGates escalation={question} target={links(question.agentId)} />
        <div className="orchestrator-entry-body">
          <QuestionBody
            markdown={question.question.markdown}
            places={places}
            linkTarget={links(question.agentId)}
          />
        </div>
        {chips.length === 0 ? null : (
          <div className="orchestrator-reading-refs">
            {chips.map((link) => (
              <LinkChip
                key={link}
                link={link}
                label={question.linkLabels?.[link]}
                target={links(contact?.agentId)}
              />
            ))}
          </div>
        )}
      </div>
      <div className="orchestrator-popover-answer">
        <AnswerComposer
          key={question.id}
          escalation={question}
          onAnswered={onAnswered}
        />
        <button
          type="button"
          className="orchestrator-popover-open"
          onClick={onOpen}
        >
          Open — full view
        </button>
      </div>
      <TaskFacts
        task={task}
        nodes={nodes}
        onMove={onMove}
        now={now}
        onFocusAgent={onFocusAgent}
        {...(question.agentId === undefined
          ? {}
          : { contact: question.agentId })}
        shown={{
          ...(contact === undefined ? {} : { agentId: contact.agentId }),
          links: question.links,
        }}
      />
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

/** A checked gate's meta line: `確認 10:12 → next 10:42`. */
export function checkWords(
  check: NonNullable<GraphNode["check"]>,
  now: number,
): string {
  const last =
    check.lastAt === undefined
      ? "Unchecked"
      : `checked ${shortClock(check.lastAt, now)}`;
  const next =
    check.nextAt === undefined
      ? ""
      : check.nextAt <= now
        ? " → next Pending check"
        : ` → next ${shortClock(check.nextAt, now)}`;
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
      : [`planned ${clockText(node.due)} (${dueWords(node.due, now)})`]),
    ...(node.check === undefined
      ? []
      : [
          node.check.lastAt === undefined
            ? "not checked yet"
            : `last check ${clockText(node.check.lastAt)}${node.check.lastNote === undefined ? "" : `“${node.check.lastNote}”`}`,
          ...(node.check.nextAt === undefined
            ? []
            : [`next check ${clockText(node.check.nextAt)}`]),
        ]),
  ].join("\n");
}

/** `11/12 15:00`, in this Mac's time zone. */
function clockText(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getMonth() + 1)}/${String(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** How far off a time is: `in 3d`, `in 5h`, `in 20m`, `Past the time`. */
export function dueWords(dueAt: number, now: number): string {
  const ms = dueAt - now;
  if (ms <= 0) return "Past the time";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `in ${String(minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `in ${String(hours)}h`;
  return `in ${String(Math.round(hours / 24))}d`;
}

// --- one task -------------------------------------------------------------------

/** Drawn again only when what it shows changed, as `PlanGraphView`. */
const TaskView = memo(function TaskView({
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
  const links = useTaskLinks(task);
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
          title={`Back to ${backTo} (⎋)`}
        >
          <span aria-hidden="true">←</span> {backTo}
        </button>
        <div className="orchestrator-reading-title">
          <span className="orchestrator-card-id">%{task.id}</span>
          <h2>{task.title}</h2>
          {task.needsAction === undefined ? null : (
            <span
              className="orchestrator-needs-mark"
              title={`Needs action: ${task.needsAction}`}
            >
              △ {task.needsAction}
            </span>
          )}
          <span className="orchestrator-state" data-state={task.status}>
            {taskStateDisplayWords(task.plan.place)}
          </span>
        </div>
        {task.status !== "done" && task.mayBeStale !== undefined ? (
          <p className="orchestrator-reading-stale">
            <span className="orchestrator-chip is-stale">May be stale</span>
            {task.mayBeStale.reasons.join("; ")}
            <span className="orchestrator-reading-stale-note">
              {" "}
              — as DevHub sees it. The orchestrator is told via
              task.needs_handling (links_closed).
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
                target={links(contact)}
              />
            ))}
          </div>
        ) : null}
        <ItemRows task={task} agentId={contact} />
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
        aria-label={`%${String(task.id)} ${task.title}`}
      >
        {task.plan.state === "waiting" ? (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">Waiting</span>
            {waitsOn(task).map((one, index) => (
              <span key={one.ref}>
                {index === 0 ? "" : " / "}
                {one.kind === "task" ? (
                  <Titled title={one.title} id={one.short} />
                ) : (
                  one.short
                )}
                {one.by === undefined ? "" : ` (${one.by})`}
                <TargetChips urls={one.urls} target={links(contact)} />
              </span>
            ))}
          </div>
        ) : null}
        {deadlineOf(task) === undefined || task.status === "done" ? null : (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">Due</span>
            {clockText(deadlineOf(task)!)} · {dueWords(deadlineOf(task)!, now)}
            {task.plan.deadline === undefined
              ? " (from the Due of a later task)"
              : ""}
            {task.plan.risk === undefined
              ? ""
              : ` · ${RISK_WORDS[task.plan.risk]}`}
          </div>
        )}
        {task.request === undefined ? null : (
          <article className="orchestrator-entry" data-role="human">
            <div className="orchestrator-entry-byline">
              You · request
              <span className="orchestrator-entry-time">
                {span(now - task.request.at)} ago
                {task.request.sentAt === undefined ? " · waiting to send" : ""}
              </span>
            </div>
            <div className="orchestrator-entry-body">
              <RichText
                source={task.request.text}
                cwd={places.bases[0]}
                places={places}
                linkTarget={links(contact)}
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
              <span className="orchestrator-card-id">!{one.id}</span>{" "}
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
                    target={links(one.agentId)}
                  />
                ))}
              </div>
            )}
            <ReleasedGates escalation={one} target={links(one.agentId)} />
            <CauseLine escalation={one} />
            <RecheckLine escalation={one} />
            <div className="orchestrator-entry-body">
              <QuestionBody
                markdown={one.question.markdown}
                places={places}
                linkTarget={links(one.agentId)}
              />
            </div>
            <AnswerComposer escalation={one} onAnswered={onAnswered} />
          </article>
        ))}
        {task.done === undefined ? null : (
          <div className="orchestrator-closed-note">
            Done {span(now - task.done.at)} ago
            {task.done.note === undefined ? "" : ` — ${task.done.note}`}
          </div>
        )}
        {questions.length === 0 && task.status !== "done" ? (
          <div className="orchestrator-closed-note">
            {task.status === "waiting"
              ? "Waiting on earlier tasks or gates. It can run once they are done."
              : "This task is in progress. If something needs your decision, a question appears here."}
          </div>
        ) : null}
      </div>
    </div>
  );
});

/**
 * A question's body: its Markdown by the conversation's renderer, and its
 * `## 添付` pictures as the conversation draws a message's attachments.
 */
function QuestionBody({
  markdown,
  places,
  linkTarget,
}: {
  readonly markdown: string;
  readonly places: ThreadPlaces;
  /** Where its links open: its task's Workspace (`taskLinkTarget`). */
  readonly linkTarget: LinkTarget | undefined;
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
      {...(linkTarget === undefined ? {} : { linkTarget })}
    />
  );
}

/** A task's Issues and pull requests, as the shared rows (`ItemRow.tsx`). */
function ItemRows({
  task,
  agentId,
}: {
  readonly task: TaskWire;
  /** The Agent it is about, over the task's own (`taskLinkTarget`). */
  readonly agentId?: string;
}) {
  const links = useTaskLinks(task);
  return (
    <ItemRowsView
      issues={task.issues ?? []}
      pulls={task.pulls ?? []}
      menuFor={useItemMenus(links(agentId))}
    />
  );
}

/** A row's click, Enter and right-click menu: the item in DevHub's browser. */
function useItemMenus(target?: LinkTarget): (url: string) => ItemRowMenu {
  const reportFailure = useAgentsPart("reportFailure");
  const bridge = devhub();
  return (url) => ({
    open: () => {
      void bridge.openLink(url, target).catch(reportFailure);
    },
    ...linkMenuHandlers(
      () =>
        urlMenu(url, {
          openLink: (link) => bridge.openLink(link, target),
          copyText: (text) => bridge.copyText(text),
        }),
      (request) => bridge.showContextMenu(request),
      reportFailure,
    ),
  });
}

/** A link of a task or a question: a `devhub:` chip, or a URL with its label. */
function LinkChip({
  link,
  label: given,
  target,
}: {
  readonly link: string;
  readonly label: string | undefined;
  /** Its task's Workspace, whose browser it opens in (`taskLinkTarget`). */
  readonly target?: LinkTarget | undefined;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const read = itemTitle(useBoardTitles().item(link));
  if (isDevhubLink(link)) return <DevhubLink href={link} />;
  const label = given ?? read;
  const bridge = devhub();
  // The conversation's link menu: Open in Browser, Copy Link (`linkMenu.ts`).
  const menu = linkMenuHandlers(
    () =>
      urlMenu(link, {
        openLink: (url) => bridge.openLink(url, target),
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
        void bridge.openLink(link, target).catch(reportFailure);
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

/** The yes button's words: the recommendation itself, cut to a button's length. */
function yesLabel(text: string): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  return [...flat].length > 40 ? `${[...flat].slice(0, 39).join("")}…` : flat;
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
  const reportFailure = useAgentsPart("reportFailure");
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
        // Main refuses to answer or close what the person is typing to.
        void devhub()
          .setEscalationDrafts([...memory.drafts.keys()])
          .catch(reportFailure);
        return next;
      });
    },
    [escalation.id, reportFailure],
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
    escalation.state === "open" ? escalationQuickReplies(escalation) : [];
  const send = useCallback(
    (words: string, choice?: string) => {
      if (words.trim() === "" || sending) return;
      setSending(true);
      setFailed(undefined);
      const request =
        choice === undefined
          ? devhub().answerEscalation(escalation.id, words)
          : devhub().answerEscalation(escalation.id, words, choice);
      void request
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
        {options.map((option) => {
          const isRecommended =
            option === YES_REPLY || option === recommended?.option;
          return (
            <button
              key={option}
              type="button"
              className="orchestrator-option"
              data-recommended={isRecommended || undefined}
              title={
                isRecommended
                  ? `推奨: ${recommended?.text ?? ""}${recommended?.reversible === false ? " (irreversible)" : ""}`
                  : undefined
              }
              disabled={sending}
              onClick={() => {
                send(option, option);
              }}
            >
              {/* "Yes" with no option of its own says what it does; the
                  recommended option is itself, marked 推奨. */}
              {option === YES_REPLY ? (
                <>
                  <span className="orchestrator-option-tag">推奨</span>
                  {yesLabel(recommended?.text ?? "")}
                </>
              ) : (
                <>
                  {option}
                  {isRecommended ? (
                    <span className="orchestrator-option-tag">推奨</span>
                  ) : null}
                </>
              )}
            </button>
          );
        })}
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
            aria-label={`Your answer to !${String(escalation.id)}`}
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
  const reportFailure = useAgentsPart("reportFailure");
  const [starting, setStarting] = useState(false);
  const { root, model, problem } = board.start;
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
          <dt>Runs</dt>
          <dd>Claude Code{model === undefined ? "" : ` (${model})`}</dd>
          <dt>Shown as</dt>
          <dd>GUI</dd>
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
  overdue: "Overdue",
  late: "Won't make it",
  behind: "Running behind",
  scope_conflict: "Scope conflict",
};
