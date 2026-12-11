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

import { previewLayout } from "../window/arrangement";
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
  TaskIssueWire,
  TaskPullWire,
  TaskWire,
} from "../../ipc/contract";
import type { AgentStatus, AppSnapshot } from "../../ipc/appShell";
import {
  DEFAULT_BOARD_SHARE,
  MAX_BOARD_SHARE,
  MIN_BOARD_SHARE,
  clampBoardShare,
} from "../../ipc/appShell";
import { ItemRowsView, type ItemRowMenu } from "./ItemRow";
import {
  RefWords,
  Titled,
  gateItemRow,
  itemTitle,
  useBoardTitles,
  type TitledItem,
} from "./orchestratorTitles";
import { StatusMark } from "../components/sidebar/StatusMark";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { focusIsOurs, useNavStack } from "./navStack";
import { linkMenuHandlers, urlMenu } from "../conversation/linkMenu";
import { RichText, type ThreadPlaces } from "./orchestratorRichText";
import { splitAttachments } from "../../model/escalationAttachments";
import { whatStands } from "../../model/forMaster";
import { withinLightbox } from "../conversation/Lightbox";
import { historyDirectionOfButton } from "../historyButtons";
import { ModeControl } from "./OrchestratorDelivery";
import { RequestButton } from "./OrchestratorRequest";
import {
  AnswerComposer,
  InstructComposer,
  PopoverFoot,
} from "./OrchestratorComposer";
import {
  BUG_RAISERS,
  BugCause,
  BugReports,
  bugActions,
} from "./OrchestratorBugReports";
import { ReportCard, reportRef, span } from "./OrchestratorReport";
import { GitHubPill } from "./OrchestratorGitHub";
import { GraphSummary } from "./OrchestratorSummary";
import { OffscreenAnswers } from "./OrchestratorOffscreen";
import { barFoot } from "./revealNode";
import { popoverView } from "../../model/orchestratorView";
import {
  CLEANUP_HELD_TITLE,
  CLEANUP_HELD_WORDS,
  QUEUED_TITLE,
  QUEUED_WORDS,
  TASK_STATE_DISPLAY_WORDS,
  taskStateDisplayWords,
  workflowStepWords,
} from "../../model/taskState";
import { findUrls } from "../../model/urlText";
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
import { waitVerdictWords } from "../../model/tasks";
import {
  taskCommandContext,
  taskCommandOffers,
  workspaceOfTaskAgent,
  type TaskCommandOffer,
} from "../../model/taskCommands";
import type { TaskCommandsWire } from "../../ipc/extensionManifest";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  planGraph,
  type GraphNode,
  type GraphNodeState,
  type PlanGraph,
} from "./planGraph";
import { useGraphPriorityDrag } from "./graphPriorityDrag";
import {
  focusAgentPane,
  focusBoard,
  useOrchestratorFocus,
} from "./orchestratorFocus";
import {
  memory,
  releaseOrchestratorMemory,
  rememberTab,
  type BoardTab,
} from "./orchestratorMemory";

export { span };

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
  { tab: "graph", label: "グラフ" },
  { tab: "terminal", label: "ターミナル" },
  { tab: "editor", label: "エディタ" },
];

/** A tab another region is laid over (the terminal's, the Editor's). */
const laidOver = (tab: BoardTab) => tab === "terminal" || tab === "editor";

export function OrchestratorBoard({
  snapshot,
}: {
  readonly snapshot: AppSnapshot;
}) {
  const board = useAgentsPart("board");
  const reportFailure = useAgentsPart("reportFailure");
  const dispatch = useAgentsPart("dispatch");
  // What a finished task or a closed escalation left in the pane's memory
  // goes as the board stops showing it; main is told the unsent answers
  // that are left.
  useEffect(() => {
    if (releaseOrchestratorMemory(board))
      void shellBridge()
        .setEscalationDrafts([...memory.drafts.keys()])
        .catch(reportFailure);
  }, [board, reportFailure]);
  // The board against the conversation: the model's share, or the drag's.
  const [dragShare, setDragShare] = useState<number | null>(null);
  const boardShare = dragShare ?? snapshot.boardShare ?? DEFAULT_BOARD_SHARE;
  const previewShare = useCallback((next: number) => {
    setDragShare(next);
    previewLayout({ boardShare: next });
  }, []);
  const commitShare = useCallback(
    (next: number) => {
      setDragShare(next);
      void dispatch({ type: "resize_orchestrator_board", share: next }).finally(
        () => {
          setDragShare(null);
          previewLayout({ boardShare: null });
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
  // The mouse's side buttons over the pane are the window's Back and
  // Forward (`historyButtons.ts`), which walk the pane's views too.
  return (
    <>
      <section
        ref={section}
        className="orchestrator-board"
        aria-label="Orchestrator のボード"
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
          <div className="orchestrator-board-title scrollbar-none">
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
              onSend={(text) => shellBridge().sendOrchestratorRequest(text)}
            />
            {/* Always choosable: the mode is DevHub's, not the agent's, and
              Start turns an off one on. */}
            <ModeControl
              board={board}
              onChoose={(mode) => {
                void shellBridge()
                  .setOrchestratorMode(mode)
                  .catch(reportFailure);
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
      </section>
      <BoardDivider
        share={boardShare}
        board={section}
        onPreview={previewShare}
        onCommit={commitShare}
      />
    </>
  );
}

/**
 * The seam between the board and the orchestrator's conversation: the
 * split's divider (`SplitDivider`'s look and keys) on the board's trailing
 * edge, its last pixel, drawn over the conversation's region and the
 * Terminal and Editor tabs' regions beside it (`--z-chrome`), its grab
 * reaching `--seam-reach` past the line either side. A sibling of the board
 * and not inside it, so the board's clip does not cut the grab. Dragged, the
 * conversation follows the pointer (`previewLayout`); let go, the model
 * keeps the share (state.json). ←/→ step it 2%; a double click goes back to
 * the default.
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
      aria-label="ボードと会話の幅を調整"
      aria-orientation="vertical"
      aria-valuemin={Math.round(MIN_BOARD_SHARE * 100)}
      aria-valuemax={Math.round(MAX_BOARD_SHARE * 100)}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      title="ドラッグで幅を調整、ダブルクリックでデフォルトに戻す"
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
 * The Terminal tab's body: the hole the Orchestrator row's Workspace's
 * terminal region is laid into (`boardTerminalRect` in
 * `model/windowLayout.ts`) — the same page, attached to the same `ws-`
 * tmux session, as that Workspace's editor area, so tmux control mode,
 * copy and links are all its own. What is drawn here is only seen until that region is over it.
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
      // The Workspace's terminal region is drawn over it.
      role="tabpanel"
      id="orchestrator-panel-terminal"
      aria-labelledby="orchestrator-tab-terminal"
      data-workspace-id={workspace?.id}
    >
      <p className="orchestrator-lane-empty">
        {workspace === undefined
          ? "Orchestrator のフォルダを開いています…"
          : `${workspace.root} 接続中…`}
      </p>
    </div>
  );
}

/**
 * The Editor tab's body: the hole the Orchestrator row's Workspace's
 * Editor region is laid into (`boardEditor`, the Terminal tab's rectangle
 * in `model/windowLayout.ts`) — the same page as that Workspace's
 * エディタ tab beside an Agent (`docs/editor.md`), so its buffers and windows
 * are one. A file of the orchestrator's folder opens here (`docs/orchestrator.md`).
 * What is drawn here is only seen until that region is over it.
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
      // The Workspace's Editor region is drawn over it.
      role="tabpanel"
      id="orchestrator-panel-editor"
      aria-labelledby="orchestrator-tab-editor"
      data-workspace-id={workspace?.id}
    >
      <p className="orchestrator-lane-empty">
        {workspace === undefined
          ? "Orchestrator のフォルダを開いています…"
          : `${workspace.root} エディタを開いています…`}
      </p>
    </div>
  );
}

/**
 * A task's agents as its popover lists them: the open ones first, each
 * group in the task's own order (the sim's F9b: a stopped duplicate listed
 * before the member at work).
 */
export function liveFirst<T extends { readonly live: boolean }>(
  agents: readonly T[],
): readonly T[] {
  return [
    ...agents.filter((one) => one.live),
    ...agents.filter((one) => !one.live),
  ];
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
  const repository = [
    ...(task.pulls ?? []),
    ...(task.issue === undefined ? [] : [task.issue]),
  ][0]?.repo;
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
    ...(task.issue === undefined ? [] : [task.issue]),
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
const NO_TASK_COMMANDS: readonly TaskCommandsWire[] = [];

/** The enabled extensions' task entries (`AppSnapshot.taskCommands`). */
const TaskCommands = createContext<readonly TaskCommandsWire[]>([]);

/**
 * The extensions' entries offered on a task's popover, in the extensions'
 * and manifests' order; one whose `when`
 * does not hold is not drawn (`model/taskCommands.ts`, main's rule too).
 */
function useTaskOffers(task: TaskWire): readonly TaskCommandOffer[] {
  const commands = useContext(TaskCommands);
  const workspaces = useContext(LinkWorkspaces);
  return useMemo(
    () =>
      commands.length === 0
        ? []
        : taskCommandOffers(
            commands,
            taskCommandContext(task, (agent) =>
              workspaceOfTaskAgent(agent, workspaces ?? []),
            ),
          ),
    [commands, task, workspaces],
  );
}

/** An entry's subcommand on the task, through main (which builds the context). */
function runTaskOffer(
  task: TaskWire,
  offer: TaskCommandOffer,
  reportFailure: (error: unknown) => void,
): void {
  void shellBridge()
    .runTaskCommand(task.id, offer.repository, offer.entry.id)
    .catch(reportFailure);
}

/**
 * A key pressed in a task's popover: an offered entry's `key`, from
 * anywhere in the popover but a field. Whether it was taken.
 */
function takeTaskKey(
  event: ReactKeyboardEvent<HTMLElement>,
  task: TaskWire,
  offers: readonly TaskCommandOffer[],
  reportFailure: (error: unknown) => void,
): boolean {
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    (event.target instanceof HTMLElement &&
      event.target.closest("input, textarea, [contenteditable]") !== null)
  )
    return false;
  const offer = offers.find((one) => one.entry.key === event.key);
  if (offer === undefined) return false;
  event.preventDefault();
  event.stopPropagation();
  runTaskOffer(task, offer, reportFailure);
  return true;
}

/**
 * The extensions' task entries (`command.task`) offered on this task, under
 * its facts; none drawn when none is offered.
 */
function TaskEntries({
  task,
  offers,
}: {
  readonly task: TaskWire;
  readonly offers: readonly TaskCommandOffer[];
}) {
  const reportFailure = useAgentsPart("reportFailure");
  if (offers.length === 0) return null;
  return (
    <div className="orchestrator-popover-entries">
      {offers.map((offer) => (
        <button
          key={`${offer.repository} ${offer.entry.id}`}
          type="button"
          className="orchestrator-popover-entry"
          data-task-entry={`${offer.repository}:${offer.entry.id}`}
          {...(offer.entry.key === undefined
            ? {}
            : { "aria-keyshortcuts": offer.entry.key })}
          onClick={() => {
            runTaskOffer(task, offer, reportFailure);
          }}
        >
          {offer.entry.title}
          {offer.entry.key === undefined ? null : (
            <kbd className="orchestrator-popover-key">{offer.entry.key}</kbd>
          )}
        </button>
      ))}
    </div>
  );
}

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

/**
 * An Issue's or pull request's identity, whatever form its URL takes:
 * `host/owner/repo#n`, lower case — an Issue and a pull request share a
 * repository's numbers, and GitHub answers either path for either. A
 * comment's anchor, `/files`, a trailing slash, `http`, `www.` and letter
 * case are the same item. Undefined for any other link.
 */
export function itemIdentity(url: string): string | undefined {
  const item =
    /^https?:\/\/(?:www\.)?([^/\s]+)\/([^/\s]+\/[^/\s#?]+)\/(?:issues|pulls?)\/(\d+)/iu.exec(
      url.trim(),
    );
  return item === null
    ? undefined
    : `${item[1]!}/${item[2]!}#${item[3]!}`.toLowerCase();
}

/**
 * A task's Issue and pull requests, as it shows them: its one controlling
 * Issue (the one it links, else the first; a task links one Issue), any
 * other Issue the data has — an anomaly, said once — and its pull requests,
 * each item once, however many URLs name it; `keys` is every item's
 * identity, for the chips that would say one again.
 */
export function taskItems(task: TaskWire): {
  readonly issue: TaskIssueWire | undefined;
  readonly pulls: readonly TaskPullWire[];
  readonly keys: ReadonlySet<string>;
} {
  const pulls = task.pulls ?? [];
  const keys = new Set(
    [...(task.issue === undefined ? [] : [task.issue]), ...pulls].map(
      (one) => itemIdentity(one.url) ?? one.url,
    ),
  );
  return { issue: task.issue, pulls, keys };
}

/** Links but those naming one of `keys` (`taskItems`): said once. */
function linksBesides(
  links: readonly string[],
  keys: ReadonlySet<string>,
): readonly string[] {
  const seen = new Set<string>();
  return links.filter((link) => {
    const key = itemIdentity(link);
    if (key === undefined) return true;
    if (keys.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The Workspaces a task is worked in, to select as the sidebar does: the
 * one its links open in (`taskLinkTarget`, its Agent's) first, then every
 * other bound agent's.
 */
function useTaskWorkspaces(
  task: TaskWire,
  prefer?: string,
): readonly { readonly id: string; readonly label: string }[] {
  const workspaces = useContext(LinkWorkspaces);
  const links = useTaskLinks(task);
  const first = links(prefer)?.workspaceId;
  const ids = [
    ...(first === undefined ? [] : [first]),
    ...taskWorkspaces(task, workspaces ?? []).map((one) => one.id),
  ];
  return [...new Set(ids)].flatMap((id) => {
    const workspace = workspaces?.find((one) => one.id === id);
    return workspace === undefined ? [] : [{ id, label: workspace.label }];
  });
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
    if (found?.state === "done" && memory.task?.id === id && !memory.task.done)
      return undefined;
    return found;
  }
  const left = memory.task;
  if (left === undefined) return undefined;
  const now = all.find((one) => one.id === left.id);
  if (now === undefined || (now.state === "done" && !left.done)) {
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

/**
 * A task's open questions, oldest first: what stands on it for the master
 * (`whatStands`) — none while a bug report stands there.
 */
function openQuestions(task: TaskWire): readonly EscalationWire[] {
  return whatStands(
    task.escalations.filter((one) => one.state === "open"),
    task.bugReports ?? [],
  ).escalations;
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
  const taskCommands = useSameShape(snapshot.taskCommands ?? NO_TASK_COMMANDS);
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
  const { close, drop } = useStackHistory<TaskWire>({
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
  // The diagram's popover: the state of the entry on screen, not a place in
  // Back and Forward (`placeView`, statiolake/project-items#166, #188).
  // Opened and closed over the diagram, and the model told so, which writes
  // it into the entry; Back closes one that is open, and Back and Forward
  // to an entry bring back the one it was left with (followed here).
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
  // comes back as the model's order (`seq`).
  const openPop = useCallback(
    (ref: string, follow = false) => {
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
  // Closed (Esc, a click outside, the node again): up to the diagram,
  // which the model writes into the entry on screen — never a step of the
  // history (`AppModel.leaveOrchestratorView`).
  const closePop = useCallback(() => {
    setTrail([]);
    setPop(undefined);
    void dispatch({ type: "leave_orchestrator_view", drawn: true }).catch(
      () => undefined,
    );
  }, [dispatch]);
  // The popover's own Back: to the node it was moved from, written over.
  const backPop = useCallback(() => {
    const to = trail[trail.length - 1];
    if (to === undefined) return;
    setTrail(trail.slice(0, -1));
    setPop(to);
    void dispatch({
      type: "show_orchestrator_view",
      view: popoverView(to),
      reason: "explicit",
      drawn: true,
    }).catch(() => undefined);
  }, [dispatch, trail]);
  // An answer sent from a popover closes it, as Esc does.
  const closePopAnswered = useCallback(() => {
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
  const openDone = open?.state === "done";
  useEffect(() => {
    memory.task =
      openId === undefined ? undefined : { id: openId, done: openDone };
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
      <TaskCommands.Provider value={taskCommands}>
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
          <OffscreenAnswers graph={under} hidden={reading} />
          {open === undefined ? null : (
            <TaskView
              key={open.id}
              task={open}
              now={now}
              leaving={!reading}
              base={taskBase(open, workspaces, board.start.root)}
              workspaces={workspaces}
              backTo="グラフ"
              onBack={back}
              onAnswered={answered}
              onFocusAgent={focusAgent}
              onFocusWorkspace={focusWorkspace}
            />
          )}
        </div>
      </TaskCommands.Provider>
    </LinkWorkspaces.Provider>
  );
}

/** A node's state in words: a task's by the one function, with its number. */
function nodeStateWords(node: {
  readonly state: GraphNodeState;
  readonly place?: TaskWire["plan"]["place"];
}): string {
  if (node.state === "gate") return "ゲート";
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
  /** A popover's agent pill: jump to it (a deliberate move). */
  readonly onFocusAgent: (agentId: string) => void;
  /** A task popover's Terminal: go to that Workspace's terminal. */
  readonly onFocusWorkspace: (workspaceId: string) => void;
  /** For a question's body: where its relative paths and pictures are. */
  readonly workspaces: AppSnapshot["workspaces"];
  /** The node whose popover is open over the diagram: one at a time. */
  readonly pop: string | undefined;
  /** Open a node's popover: the entry's state, not a place (`placeView`). */
  readonly onPop: (ref: string, follow?: boolean) => void;
  /** The node the popover was moved from, for its Back. */
  readonly backTo: string | undefined;
  readonly onBackPop: () => void;
  /** Its own close (Esc, a click outside, the node again). */
  readonly onClosePop: () => void;
  /** An answer sent from a popover: closed, as Esc does. */
  readonly onClosePopAnswered: () => void;
  /** The history entry on screen: the popover's scroll is kept per entry. */
  readonly entry: number | undefined;
}) {
  const graph = useMemo(() => planGraph(board), [board]);
  // On a touch device the diagram is drawn to fit the pane's width (never
  // under `MIN_FIT`, where its words stop being readable and it scrolls
  // inside its pane): a page that scrolls sideways to see its lines is not
  // one to read a plan on.
  const fitBox = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const reportFailure = useAgentsPart("reportFailure");
  const [fit, setFit] = useState(1);
  const priority = useGraphPriorityDrag(
    graph.nodes,
    canvas,
    fit,
    (task, anchor, before) => {
      void shellBridge()
        .moveOrchestratorTask(task, anchor, before)
        .catch(reportFailure);
    },
  );
  const drop = priority.preview?.drop;
  useLayoutEffect(() => {
    const pane = fitBox.current?.closest<HTMLElement>(".orchestrator-graph");
    if (!pane || typeof window.matchMedia !== "function") return undefined;
    if (!window.matchMedia("(pointer: coarse)").matches) {
      setFit(1);
      return undefined;
    }
    const measure = () => {
      // The pane's room, less its padding and scrollbar gutter.
      const room = pane.clientWidth - 8;
      setFit(
        room <= 0 ? 1 : Math.min(1, Math.max(MIN_FIT, room / graph.width)),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(pane);
    return () => {
      watch.disconnect();
    };
  }, [graph.width]);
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
      <p className="orchestrator-lane-empty">未完了のタスクはありません</p>
    );
  return (
    <div
      ref={fitBox}
      className="orchestrator-graph-fit"
      style={{ width: graph.width * fit, height: graph.height * fit }}
    >
      <div
        ref={canvas}
        className="orchestrator-graph-canvas"
        style={{
          width: graph.width,
          height: graph.height,
          ...(fit < 1
            ? { transform: `scale(${String(fit)})`, transformOrigin: "0 0" }
            : {}),
        }}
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
          // The contact, as `%N` names it; else the latest bound.
          const main =
            nodeTask?.agents.find(
              (one) => one.agentId === nodeTask.pickedAgentId,
            ) ?? nodeTask?.agents.at(-1);
          const body = (
            <>
              <span className="orchestrator-node-head">
                <span className="orchestrator-node-id">{node.label}</span>
                {/* Its agents' work states, as the sidebar draws them: seen
                  here without opening it (the popover's pills jump). */}
                {(nodeTask?.agents ?? [])
                  .filter(
                    (one) =>
                      one !== main && one.live && one.status !== undefined,
                  )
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
                    title={one.title ?? one.word}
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
              {node.kind === "task" ? (
                // Its main agent, as a pill: not a button in a button (the
                // popover's pills jump). No date: it is DevHub's own guess.
                <span className="orchestrator-node-meta">
                  {main === undefined ? null : (
                    <span
                      className="orchestrator-chip is-agent orchestrator-node-pill"
                      title={
                        main.status === undefined
                          ? main.name
                          : `${main.name}: ${main.status}`
                      }
                    >
                      {main.status === undefined ? null : (
                        <StatusMark
                          status={main.status as AgentStatus}
                          unread={undefined}
                        />
                      )}
                      <span className="orchestrator-node-pill-name">
                        {main.name}
                      </span>
                    </span>
                  )}
                </span>
              ) : node.check === undefined ? (
                <span className="orchestrator-node-meta">
                  {node.by === undefined ? "" : `担当: ${node.by}`}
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
            width: NODE_WIDTH,
            // A task's node is placed by its slot (below), a gate by itself.
            ...(node.taskId === undefined ? { left: node.x, top: node.y } : {}),
            ...(node.state === "answer"
              ? {
                  "--ripple-delay": rippleDelay(ripples.current, node.ref),
                  // The ripple ends 8px out on every side (orchestrator.css).
                  "--ripple-x": 1 + 16 / NODE_WIDTH,
                }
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
              style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
            >
              <button
                type="button"
                className="orchestrator-node"
                data-task-id={task.id}
                data-state={node.state}
                data-bug={task.bugReports === undefined ? undefined : true}
                data-queued={node.queued}
                data-stalled={node.stalled || undefined}
                data-risk={node.risk}
                data-pinned={node.pinned}
                style={style}
                aria-label={label}
                data-ref={node.ref}
                {...light}
                aria-haspopup="dialog"
                aria-expanded={pop === node.ref}
                {...priority.forNode(task.id, toggle)}
              >
                {body}
                {priority.canMove(task.id) ? (
                  <span
                    className="orchestrator-priority-grip"
                    aria-hidden="true"
                  >
                    <span />
                  </span>
                ) : null}
              </button>
              <PinToggle task={task} className="orchestrator-node-pin" />
            </div>
          );
        })}
        {drop === undefined ? null : (
          <div
            className="orchestrator-priority-drop"
            aria-hidden="true"
            style={{
              left: drop.anchor.x,
              top: drop.anchor.y + (drop.before ? -7 : NODE_HEIGHT + 7),
              width: NODE_WIDTH,
            }}
          />
        )}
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
            graph={graph}
            fit={fit}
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
            ) : popTask === undefined ? null : openQuestions(popTask).length >
                0 || popTask.bugReports !== undefined ? (
              // An open question is answered here whatever the node says:
              // a member's run started by an instruction leaves a question
              // the person is typing to (the node says 処理中 meanwhile).
              // A bug report is drawn the same way (project-items#191).
              <QuestionDetails
                task={popTask}
                node={popNode}
                now={now}
                places={taskPlaces(
                  popTask,
                  workspaces,
                  taskBase(popTask, workspaces, board.start.root),
                )}
                onAnswered={onClosePopAnswered}
                onFocusAgent={onFocusAgent}
                onFocusWorkspace={onFocusWorkspace}
              />
            ) : (
              <TaskDetails
                task={popTask}
                node={popNode}
                now={now}
                onFocusAgent={onFocusAgent}
                onFocusWorkspace={onFocusWorkspace}
              />
            )}
          </GraphPopover>
        )}
      </div>
    </div>
  );
});

/** Each popover's scroll, by history entry and node (`GraphPopover`). */
const popoverScroll = new Map<string, number>();

/**
 * A node's flags, as its card and its popover say them: stalled and late
 * are the danger's; behind a warning; its run-queue place.
 */
/**
 * The mark of a 処理中 task held for a member's run slot
 * (`TaskWire.queued`), beside its state wherever a view says it: the node's
 * flag, drawn the same in a popover's lists and the task's view.
 */
export function QueuedMark() {
  return (
    <span
      className="orchestrator-node-flag"
      data-tone="queue"
      title={QUEUED_TITLE}
    >
      {QUEUED_WORDS}
    </span>
  );
}

function nodeFlags(node: GraphNode): readonly {
  readonly word: string;
  readonly tone: string;
  readonly title?: string;
}[] {
  return [
    // 処理中 held for a run slot: first, so it is never folded into the
    // count (`TaskWire.queued`). Its state stays 処理中.
    ...(node.queued === true
      ? [{ word: QUEUED_WORDS, tone: "queue", title: QUEUED_TITLE }]
      : []),
    // Closed or dropped, its cleanup held at a worktree's leftovers
    // (`TaskWire.cleanupHold`): the leader's to settle, marked whatever
    // its state while it does.
    ...(node.cleanupHeld === true
      ? [
          {
            word: CLEANUP_HELD_WORDS,
            tone: "warning",
            title: CLEANUP_HELD_TITLE,
          },
        ]
      : []),
    // A gate past its expected time (`gate_overdue`, the gate's own row).
    ...(node.kind === "gate" && node.stalled
      ? [{ word: "期限超過", tone: "danger" }]
      : []),
    ...(node.risk === undefined
      ? []
      : [
          {
            word: RISK_WORDS[node.risk],
            tone: node.risk === "behind" ? "warning" : "danger",
          },
        ]),
    // A gate on its own PR or Issue holds nothing: said, so nobody waits.
    ...(node.voidGates === undefined
      ? []
      : [{ word: "自分自身を待つゲートは無効", tone: "warning" }]),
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
                （完了）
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
                {node.queued === true ? (
                  <>
                    {" "}
                    <QueuedMark />
                  </>
                ) : null}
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
/** Least scale a diagram is drawn at to fit a touch device's width. */
const MIN_FIT = 0.5;

/**
 * Where a node's popover goes: beside the node (right, left), else below or
 * above it, whichever hides the least of the diagram. It never covers the
 * node itself, and the other nodes and the lines drawn count against a place
 * in proportion to what they lose. Only when no place leaves the node clear
 * (a small pane) is it put over it, inside the view.
 */
function placeBeside(
  node: GraphNode,
  graph: PlanGraph,
  size: { readonly width: number; readonly height: number },
  view: {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
  },
  scale = 1,
): { readonly left: number; readonly top: number } {
  const GAP = 10;
  const clampX = (x: number) =>
    Math.max(view.left, Math.min(x, view.right - size.width));
  const clampY = (y: number) =>
    Math.max(view.top, Math.min(y, view.bottom - size.height));
  // Everything here is in screen pixels: the diagram's are `scale` of theirs.
  const nodeW = NODE_WIDTH * scale;
  const nodeH = NODE_HEIGHT * scale;
  const nx = node.x * scale;
  const ny = node.y * scale;
  const candidates = [
    { left: nx + nodeW + GAP, top: ny },
    { left: nx - GAP - size.width, top: ny },
    { left: nx, top: ny + nodeH + GAP },
    { left: nx, top: ny - GAP - size.height },
  ].map((one) => ({ left: clampX(one.left), top: clampY(one.top) }));
  const hits = (
    one: { readonly left: number; readonly top: number },
    x: number,
    y: number,
    w: number,
    h: number,
  ) =>
    one.left < x + w &&
    one.left + size.width > x &&
    one.top < y + h &&
    one.top + size.height > y;
  // Points along every line, as drawn: a line is in the way where one is.
  const points: { x: number; y: number }[] = [];
  for (const edge of graph.edges) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", edge.path);
    if (typeof path.getTotalLength !== "function") continue;
    const length = path.getTotalLength();
    for (let at = 0; at <= length; at += 8) {
      const point = path.getPointAtLength(at);
      points.push({ x: point.x * scale, y: point.y * scale });
    }
  }
  let best: { left: number; top: number } | undefined;
  let bestScore = Infinity;
  for (const one of candidates) {
    if (hits(one, nx, ny, nodeW, nodeH)) continue;
    let score = 0;
    for (const other of graph.nodes) {
      if (other.ref === node.ref) continue;
      if (hits(one, other.x * scale, other.y * scale, nodeW, nodeH))
        score += 1000;
    }
    for (const point of points) {
      if (hits(one, point.x, point.y, 0, 0)) score += 1;
    }
    if (score < bestScore) {
      bestScore = score;
      best = one;
    }
  }
  return best ?? candidates[0]!;
}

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
  graph,
  fit,
  entry,
  back,
  onClose,
  children,
}: {
  readonly node: GraphNode;
  readonly question: EscalationWire | undefined;
  readonly canvasWidth: number;
  /** The diagram: what the popover is placed clear of. */
  readonly graph: PlanGraph;
  /** The diagram's scale on screen (1 but on a touch device). */
  readonly fit: number;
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
  // Over every region drawn over the board: `--z-popover` in the one
  // stacking order, since no region isolates its content.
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
      // What the counts bar covers is not shown: the popover goes below it.
      const foot = barFoot(pane);
      // The area left to it, edge to edge: what the pane shows under the bar,
      // without its scrollbar.
      const gutter = {
        x: Math.max(0, pane.offsetWidth - pane.clientWidth),
        y: Math.max(0, pane.offsetHeight - pane.clientHeight),
      };
      const area = {
        left: shown.left - origin.left,
        right: shown.right - origin.left - gutter.x,
        top: foot - origin.top,
        bottom: shown.bottom - origin.top - gutter.y,
      };
      const z = fit;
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
          left: area.left / z,
          top: area.top / z,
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
      // Measured at the size it is about to take, so its foot stays shown.
      element.style.width = `${width}px`;
      element.style.maxHeight = `${maxHeight}px`;
      element.style.height = "";
      const height = Math.min(element.offsetHeight, maxHeight);
      const { left, top } = placeBeside(
        node,
        graph,
        { width, height },
        view,
        z,
      );
      // On screen the diagram is `z` of its size: the popover is laid in
      // screen pixels and set back by the scale, as its own is (below).
      setPlace({
        left: left / z,
        top: top / z,
        width,
        maxHeight,
        height: undefined,
        full: false,
      });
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
  }, [node, right, canvasWidth, graph, fit]);
  useEffect(() => {
    const away = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target === null || box.current?.contains(target)) return;
      // A press in a picture opened large is the lightbox's own.
      if (withinLightbox(target)) return;
      // The mouse's side buttons are Back and Forward, answered on their
      // release (`historyButtons.ts`); Back closes the popover itself. A
      // press closing it first made one press two steps: the close, then
      // the Back from the diagram it left (statiolake/project-items#166).
      if (historyDirectionOfButton(event.button) !== undefined) return;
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
        ...(fit < 1
          ? { transform: `scale(${String(1 / fit)})`, transformOrigin: "0 0" }
          : {}),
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
            title="戻る (Alt+Left)"
          >
            ‹ 戻る
            {back.to === undefined ? "" : `: ${back.to.label}`}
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
  except,
}: {
  readonly urls: readonly string[] | undefined;
  /** The task's Workspace, where they open (`taskLinkTarget`). */
  readonly target: LinkTarget | undefined;
  /** Items shown already, as rows of the task's (`taskItems`). */
  readonly except?: ReadonlySet<string>;
}) {
  const shown =
    urls === undefined ? [] : linksBesides(urls, except ?? new Set<string>());
  if (shown.length === 0) return null;
  return (
    <>
      {" "}
      {shown.map((url) => (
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
  // Each condition is said once, in the heading; the row says in full only
  // those the heading names by their item's title.
  const detailed = gate.conditions.filter(
    (one) => conditionHeading(one) !== one.full,
  );
  return (
    <div className="orchestrator-popover-body">
      <h3 className="orchestrator-popover-title">
        <span className="orchestrator-popover-heading">
          {/* Its URLs linked here, where the condition is said. */}
          {gate.conditions.map((one, at) => (
            <span key={one.words}>
              {at === 0 ? "" : " / "}
              <LinkedWords text={conditionHeading(one)} />
            </span>
          ))}
        </span>
        <span className="orchestrator-card-id">ゲート {gate.id}</span>
        {gate.stalled === true ? (
          <span className="orchestrator-node-flag" data-tone="danger">
            期限超過
          </span>
        ) : null}
      </h3>
      {gate.note === undefined ? null : (
        <p className="orchestrator-popover-note">
          <LinkedWords text={gate.note} />
        </p>
      )}
      <dl className="orchestrator-popover-facts">
        {detailed.length === 0 ? null : (
          <>
            <dt>待っているもの</dt>
            <dd>
              <ul>
                {detailed.map((one) => (
                  <li key={one.words}>
                    <LinkedWords text={one.full} />
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        <dt>満たす主体</dt>
        <dd>{gate.by}</dd>
        {gate.expectAt === undefined ? null : (
          <>
            <dt>予定</dt>
            <dd>
              {clockText(gate.expectAt)} · {dueWords(gate.expectAt, now)}
              {gate.stalled === true ? "（経過）" : ""}
            </dd>
          </>
        )}
        {gate.check === undefined ? null : (
          <>
            <dt>確認</dt>
            <dd>
              {gate.check.lastAt === undefined
                ? "未確認"
                : `${clockText(gate.check.lastAt)}${gate.check.lastNote === undefined ? "" : `「${gate.check.lastNote}」`}`}
              {gate.check.nextAt === undefined
                ? ""
                : ` → 次回 ${clockText(gate.check.nextAt)}`}
            </dd>
          </>
        )}
        {gate.after.length === 0 ? null : (
          <>
            <dt>この後</dt>
            <dd>
              <NodeLinks refs={gate.after} nodes={nodes} onMove={onMove} />
            </dd>
          </>
        )}
        <dt>待機対象</dt>
        <dd>
          {gate.before.length === 0 ? (
            "なし"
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
  const words = pinned ? "ピン留め中 — 解除" : "ピン留め";
  return (
    <button
      type="button"
      className={className}
      aria-pressed={pinned}
      aria-label={words}
      title={`${words}: モード（Off / Saving）や同時実行数の上限にかかわらず開始する。`}
      onClick={() => {
        void shellBridge()
          .setOrchestratorTaskPinned(task.id, !pinned)
          .catch(reportFailure);
      }}
    >
      <PinMark />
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
  workspaces,
  onFocusWorkspace,
  shortcut,
  raised,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
  /** Where it is worked (`useTaskWorkspaces`): each selects it. */
  readonly workspaces: readonly {
    readonly id: string;
    readonly label: string;
  }[];
  readonly onFocusWorkspace: (workspaceId: string) => void;
  /** `t` selects the first (the popover's own key). */
  readonly shortcut: boolean;
  /** What the popover is about, raised on it: its number (`!N`, `bug N`) beside the task's. */
  readonly raised?: string;
}) {
  // The pin is the mark at the head's right (as on the board's cards), not
  // a flag; the state is said once — by its Step, in the state's colour,
  // when the task has a workflow, else in words.
  const flags = nodeFlags(node);
  const step = workflowStepWords(task.workflow);
  return (
    <>
      <h3 className="orchestrator-popover-title">
        <span className="orchestrator-card-id">
          %{task.id}
          {raised === undefined ? "" : ` (${raised})`}
        </span>
        <span className="orchestrator-popover-heading conversation-selectable">
          {task.title}
        </span>
        {task.done === undefined ? (
          <PinToggle task={task} className="orchestrator-popover-pin" />
        ) : null}
      </h3>
      <p className="orchestrator-popover-flags">
        {step === undefined ? (
          <span
            className="orchestrator-popover-status"
            data-state={node.state}
            data-queued={node.queued}
          >
            {nodeStateWords(node)}
          </span>
        ) : null}
        {flags.map((one) => (
          <span
            key={one.word}
            className="orchestrator-node-flag"
            data-tone={one.tone}
            title={one.title}
          >
            {one.word}
          </span>
        ))}
        {task.plan.estimate === undefined ? null : (
          <span className="orchestrator-popover-sub">
            見積もり {task.plan.estimate}
          </span>
        )}
        {step === undefined ? null : (
          <span
            className="orchestrator-popover-step"
            data-anomaly={step.anomaly || undefined}
            title={nodeStateWords(node)}
          >
            <span className="orchestrator-popover-sub">ステップ</span>{" "}
            <span
              className={
                step.anomaly
                  ? "orchestrator-step-anomaly"
                  : "orchestrator-popover-status"
              }
              data-state={node.state}
            >
              {step.step}
            </span>{" "}
            <span className="orchestrator-popover-sub">{step.project}</span>
          </span>
        )}
      </p>
      {workspaces.length === 0 ? null : (
        <p className="orchestrator-popover-workspace">
          <span className="orchestrator-popover-sub">ワークスペース</span>
          {workspaces.map((workspace, index) => {
            const key = shortcut && index === 0;
            return (
              <button
                key={workspace.id}
                type="button"
                className="orchestrator-chip is-link is-workspace"
                aria-label={`ワークスペース ${workspace.label}${key ? " (t)" : ""}`}
                aria-keyshortcuts={key ? "t" : undefined}
                title={`このワークスペースを選択（サイドバーと同じ）${key ? " (t)" : ""}`}
                onClick={() => {
                  onFocusWorkspace(workspace.id);
                }}
              >
                <FolderGlyph />
                {workspace.label}
              </button>
            );
          })}
        </p>
      )}
    </>
  );
}

/**
 * A task's facts, under its popover's head: its controlling Issue and pull
 * requests on top, on rows of their own, each once (`taskItems`), then its
 * agents and other links, the router's passing, then the rest: pin,
 * instruction, start, deadline, what is before and after it (each a way
 * there). What the popover shows elsewhere is not said again (`shown`).
 */
function TaskFacts({
  task,
  now,
  onFocusAgent,
  contact,
  shown,
  question,
}: {
  readonly task: TaskWire;
  readonly now: number;
  readonly onFocusAgent: (agentId: string) => void;
  /** An open question's agent: where its links open. */
  readonly contact?: string;
  /** What the popover shows above already: an agent pill, link chips. */
  readonly shown?: {
    readonly agentId?: string;
    readonly links: readonly string[];
  };
  /** What the popover is about: what it is, who raised it and when, as facts. */
  readonly question?: {
    readonly label: "エスカレーション" | "不具合報告";
    readonly at: number;
    readonly raiser: string | undefined;
    readonly contact: TaskAgentWire | undefined;
  };
}) {
  const links = useTaskLinks(task);
  const due = deadlineOf(task);
  const agents = liveFirst(
    task.agents.filter((one) => one.agentId !== shown?.agentId),
  );
  // A task links nothing but its Issue and pull requests, which have rows.
  const chips: readonly string[] = [];
  return (
    <section
      className="orchestrator-popover-context"
      aria-label={`タスク %${String(task.id)}`}
    >
      <ItemRows task={task} agentId={contact} />
      {agents.length === 0 && chips.length === 0 ? null : (
        <div className="orchestrator-reading-refs">
          {agents.flatMap((agent) => [
            <AgentPill
              key={agent.agentId}
              agent={agent}
              onFocusAgent={onFocusAgent}
            />,
            agent.directTalk === undefined ? null : (
              <EndDirectTalk key={`direct-${agent.agentId}`} agent={agent} />
            ),
          ])}
          {chips.map((link) => (
            <LinkChip
              key={link}
              link={link}
              label={undefined}
              target={links(contact)}
            />
          ))}
        </div>
      )}
      <PassedByScreening task={task} />
      <dl className="orchestrator-popover-facts">
        {question === undefined ? null : (
          <>
            <dt>{question.label}</dt>
            <dd>{span(now - question.at)} 前</dd>
            <dt>起票者</dt>
            <dd>
              {question.contact === undefined ? (
                question.raiser
              ) : (
                <>
                  {question.raiser === undefined
                    ? null
                    : `${question.raiser}、対象: `}
                  <AgentPill
                    agent={question.contact}
                    onFocusAgent={onFocusAgent}
                  />
                </>
              )}
            </dd>
          </>
        )}
        {task.request === undefined ? null : (
          <>
            <dt>リクエスト</dt>
            <dd>
              {task.request.text}
              {task.request.sentAt === undefined ? " · 送信待ち" : ""}
            </dd>
          </>
        )}
        {task.instruction === undefined ? null : (
          <>
            <dt>
              {task.instructionHeld === true
                ? "指示（保留: エージェントがターミナル）"
                : "指示"}
            </dt>
            <dd>{task.instruction.map((one) => one.text).join(" / ")}</dd>
          </>
        )}
        {task.trustWait === undefined ? null : (
          <>
            <dt>開始</dt>
            <dd data-trust-wait>{task.trustWait} についての信頼の回答待ち</dd>
          </>
        )}
        {task.waitVerdict === undefined ? null : (
          <>
            <dt>待機の確認</dt>
            <dd data-wait-verdict={task.waitVerdict.verdict}>
              {waitVerdictWords(task.waitVerdict, clockText)}
            </dd>
          </>
        )}
        {due === undefined ? null : (
          <>
            <dt>{task.plan.deadline === undefined ? "最遅終了" : "期限"}</dt>
            <dd>
              {clockText(due)} · {dueWords(due, now)}
              {task.plan.deadline !== undefined &&
              task.plan.latestFinish !== undefined &&
              task.plan.latestFinish.at !== task.plan.deadline.at
                ? `（最遅終了 ${clockText(task.plan.latestFinish.at)}）`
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
  now,
  onFocusAgent,
  onFocusWorkspace,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
  readonly now: number;
  readonly onFocusAgent: (agentId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  const workspaces = useTaskWorkspaces(task);
  const first = workspaces[0];
  const offers = useTaskOffers(task);
  const reportFailure = useAgentsPart("reportFailure");
  return (
    <div
      className="orchestrator-popover-body"
      onKeyDown={(event) => {
        // An extension's entry by its key (never `t`: the manifest refuses it).
        if (takeTaskKey(event, task, offers, reportFailure)) return;
        // `t`: its Workspace, from anywhere in the popover but a field (it
        // has none; a pill's own keys are Enter).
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
        <PopoverHead
          task={task}
          node={node}
          workspaces={workspaces}
          onFocusWorkspace={onFocusWorkspace}
          shortcut
        />
      </header>
      <TaskFacts task={task} now={now} onFocusAgent={onFocusAgent} />
      <TaskEntries task={task} offers={offers} />
      {/* The instruction, always at the popover's foot. */}
      <PopoverFoot task={task} question={undefined} onAnswered={noAnswer} />
    </div>
  );
}

/** A popover with no question takes no answer. */
function noAnswer(): void {
  throw new Error("a task popover with no question was answered");
}

/**
 * The escalations a member wrote that the leader's screening turn
 * released to the person (`escalation screen … release`): that the
 * leader's screening passed them, and why, so the person sees they were
 * screened first.
 */
export function PassedByScreening({ task }: { readonly task: TaskWire }) {
  const passed = task.escalations.filter(
    (one) => one.screened !== undefined && one.state !== "withdrawn",
  );
  if (passed.length === 0) return null;
  return (
    <ul
      className="orchestrator-answered-for-you"
      aria-label="リーダーの審査からあなたに回された質問"
    >
      {passed.map((one) => (
        <li key={one.id} data-screened-by={one.screened!.by}>
          <strong>リーダーの審査からあなたに回された</strong>: “{one.title}”{" "}
          <span className="orchestrator-card-id">!{one.id}</span>
          <br />
          あなたに回された理由: {one.screened!.reason}
        </li>
      ))}
    </ul>
  );
}

/** What a question was raised in, as DevHub recorded it: a small line. */
function CauseLine({ escalation }: { readonly escalation: EscalationWire }) {
  if (escalation.origin === "devhub") {
    // The ledger's `<kind> <marks>` says what it is, its kind first; the
    // board's kind beside it would say it twice.
    const kind = escalation.subject ?? escalation.kind;
    return (
      <p
        className="orchestrator-cause"
        data-cause="devhub"
        {...(kind === "" ? {} : { title: kind })}
      >
        DevHub が起票
        {kind === "" ? null : (
          <>
            {" "}
            (<RefWords text={kind} linked />)
          </>
        )}
      </p>
    );
  }
  return null;
}

/**
 * The person talks with a task's agent directly (`TaskAgentWire.directTalk`):
 * said beside its pill, with the end of it — the same act as the switch on
 * its conversation's banner (`OrchestratorService.setDirectTalk` off), after
 * which the held deliveries go and the leader catches up (`direct_talk`).
 */
function EndDirectTalk({ agent }: { readonly agent: TaskAgentWire }) {
  const reportFailure = useAgentsPart("reportFailure");
  const [ending, setEnding] = useState(false);
  return (
    <button
      type="button"
      className="orchestrator-chip"
      disabled={ending}
      aria-busy={ending || undefined}
      title={`${agent.name} と直接対話中: Orchestrator からの配信を保留中。`}
      onClick={() => {
        setEnding(true);
        shellBridge()
          .setAgentDirect(agent.agentId, false)
          .catch((error: unknown) => {
            reportFailure(error);
          })
          .finally(() => {
            setEnding(false);
          });
      }}
    >
      直接対話を終了
    </button>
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
          ? `${agent.name} を表示 — 直接対話する`
          : agent.resumable
            ? `${agent.name} を会話のまま再開して表示`
            : `${agent.name} は停止中で、続けられる会話がない`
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
        shellBridge()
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
              ? "停止中 · 再開可能"
              : "停止中"}
        </span>
      )}
    </button>
  );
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
  now,
  places,
  onAnswered,
  onFocusAgent,
  onFocusWorkspace,
}: {
  readonly task: TaskWire;
  readonly node: GraphNode;
  readonly now: number;
  readonly places: ThreadPlaces;
  readonly onAnswered: () => void;
  /** An agent pill: jump to it (the popover stays its entry's). */
  readonly onFocusAgent: (agentId: string) => void;
  /** Its Workspace selected, as the sidebar does. */
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  const links = useTaskLinks(task);
  // What stands on it for the master (`whatStands`): its first open bug
  // report, else its first open escalation — never both. Either is drawn
  // the same way, in this one popover (statiolake/project-items#191).
  const bug = task.bugReports?.[0];
  const question = bug === undefined ? openQuestions(task)[0] : undefined;
  const workspaces = useTaskWorkspaces(task, question?.agentId);
  const offers = useTaskOffers(task);
  const reportFailure = useAgentsPart("reportFailure");
  if (question === undefined && bug === undefined) return null;
  const contact =
    question === undefined
      ? undefined
      : task.agents.find((one) => one.agentId === question.agentId);
  const recommendation = question?.recommendation;
  // Its links but its task's Issue and pull requests, whatever URL names
  // them: those are the task's rows, above, once.
  const { keys } = taskItems(task);
  const chips =
    question === undefined ? [] : linksBesides(question.links, keys);
  // Who raised it, by its origin, never guessed: DevHub by a rule, the
  // orchestrator (the leader), else the member — its pill when it is one of
  // the task's agents; a bug report's by its own origin.
  const raiser =
    bug !== undefined
      ? BUG_RAISERS[bug.origin]
      : question!.origin === "devhub"
        ? "DevHub"
        : question!.origin === "leader"
          ? "Orchestrator"
          : contact === undefined
            ? "メンバー"
            : undefined;
  const card =
    bug !== undefined ? (
      <ReportCard
        kind="bug"
        id={bug.id}
        title={bug.title}
        place="popover"
        at={bug.at}
        now={now}
        blocking={bug.blocking}
        cause={<BugCause report={bug} />}
        body={
          <QuestionBody
            markdown={bug.markdown}
            places={places}
            linkTarget={links(undefined)}
          />
        }
      >
        <TaskEntries task={task} offers={offers} />
      </ReportCard>
    ) : (
      <ReportCard
        kind="escalation"
        id={question!.id}
        title={question!.title}
        place="popover"
        at={question!.question.at}
        now={now}
        cause={<CauseLine escalation={question!} />}
        {...(recommendation === undefined
          ? {}
          : { recommendation: recommendation.text })}
        body={
          <QuestionBody
            markdown={question!.question.markdown}
            places={places}
            linkTarget={links(question!.agentId)}
          />
        }
        refs={
          chips.length === 0 ? undefined : (
            <div className="orchestrator-reading-refs">
              {chips.map((link) => (
                <LinkChip
                  key={link}
                  link={link}
                  label={question!.linkLabels?.[link]}
                  target={links(contact?.agentId)}
                />
              ))}
            </div>
          )
        }
      >
        <TaskEntries task={task} offers={offers} />
      </ReportCard>
    );
  return (
    <div
      className="orchestrator-popover-body orchestrator-popover-question"
      onKeyDown={(event) => {
        takeTaskKey(event, task, offers, reportFailure);
      }}
    >
      <header className="orchestrator-popover-head">
        <PopoverHead
          task={task}
          node={node}
          workspaces={workspaces}
          onFocusWorkspace={onFocusWorkspace}
          shortcut={false}
          raised={
            bug !== undefined
              ? reportRef("bug", bug.id)
              : reportRef("escalation", question!.id)
          }
        />
      </header>
      <TaskFacts
        task={task}
        now={now}
        onFocusAgent={onFocusAgent}
        {...(question?.agentId === undefined
          ? {}
          : { contact: question.agentId })}
        shown={{
          ...(contact === undefined ? {} : { agentId: contact.agentId }),
          links: question?.links ?? [],
        }}
        question={{
          label: bug === undefined ? "エスカレーション" : "不具合報告",
          at: bug === undefined ? question!.question.at : bug.at,
          raiser,
          contact,
        }}
      />
      {card}
      {/* Held at the popover's foot while what was raised scrolls above
          it: its quick replies — an escalation's options, a bug report's
          special actions — the words and the pictures together, so it
          reads while one types. */}
      <PopoverFoot
        key={
          bug === undefined
            ? `!${String(question!.id)}`
            : `bug ${String(bug.id)}`
        }
        task={task}
        question={question}
        {...(bug === undefined ? {} : { actions: bugActions(bug) })}
        onAnswered={onAnswered}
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
      ? "未確認"
      : `確認 ${shortClock(check.lastAt, now)}`;
  const next =
    check.nextAt === undefined
      ? ""
      : check.nextAt <= now
        ? " → 次回 確認待ち"
        : ` → 次回 ${shortClock(check.nextAt, now)}`;
  return `${last}${next}`;
}

/** A gate's whole say, on hover: who, when expected, its checks. */
function gateTooltip(node: GraphNode, now: number): string | undefined {
  if (node.kind !== "gate") return undefined;
  return [
    node.title,
    ...(node.by === undefined ? [] : [`担当: ${node.by}`]),
    ...(node.due === undefined
      ? []
      : [`予定 ${clockText(node.due)}（${dueWords(node.due, now)}）`]),
    ...(node.check === undefined
      ? []
      : [
          node.check.lastAt === undefined
            ? "未確認"
            : `前回の確認 ${clockText(node.check.lastAt)}${node.check.lastNote === undefined ? "" : `“${node.check.lastNote}”`}`,
          ...(node.check.nextAt === undefined
            ? []
            : [`次回の確認 ${clockText(node.check.nextAt)}`]),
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
  if (ms <= 0) return "期限超過";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `あと ${String(minutes)} 分`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `あと ${String(hours)} 時間`;
  return `あと ${String(Math.round(hours / 24))} 日`;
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
  /** The person's answer was sent: at the click, not its round trip. */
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
      : liveFirst(task.agents);
  // Its Issue and pull requests have rows of their own.
  const items = taskItems(task);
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
          aria-label={`${backTo} に戻る`}
          title={`${backTo} に戻る (⎋)`}
        >
          <span aria-hidden="true">←</span> {backTo}
        </button>
        <div className="orchestrator-reading-title">
          <span className="orchestrator-card-id">%{task.id}</span>
          <h2>{task.title}</h2>
          {task.needsAction === undefined ? null : (
            <span
              className="orchestrator-needs-mark"
              title={`要対応: ${task.needsAction}`}
            >
              △ {task.needsAction}
            </span>
          )}
          <span
            className="orchestrator-state"
            data-state={task.state}
            data-queued={task.queued}
          >
            {taskStateDisplayWords(task.plan.place)}
          </span>
          {task.queued === true ? <QueuedMark /> : null}
        </div>
        {task.trustWait === undefined ? null : (
          <p className="orchestrator-reading-stale" data-trust-wait>
            開始は {task.trustWait} についての信頼の回答待ち
          </p>
        )}
        {task.state !== "done" && task.mayBeStale !== undefined ? (
          <p className="orchestrator-reading-stale">
            <span className="orchestrator-chip is-stale">古い可能性あり</span>
            {task.mayBeStale.reasons.join("; ")}
            <span className="orchestrator-reading-stale-note">
              {" "}
              — DevHub から見た状態。ワークフローが done = "auto"
              の状態を読むと、DevHub がタスクを自動で閉じる。
            </span>
          </p>
        ) : null}
        {shownAgents.length > 0 ? (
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
                    title="プロファイル本来のモデルに代えて指定したモデル"
                  >
                    {agent.model}
                  </span>
                )}
              </AgentPill>,
              agent.directTalk === undefined ? null : (
                <EndDirectTalk key={`direct-${agent.agentId}`} agent={agent} />
              ),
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
            <span className="orchestrator-task-label">待機</span>
            {waitsOn(task).map((one, index) => (
              <span key={one.ref}>
                {index === 0 ? "" : " / "}
                {one.kind === "task" ? (
                  <Titled title={one.title} id={one.short} />
                ) : (
                  one.short
                )}
                {one.by === undefined ? "" : ` (${one.by})`}
                <TargetChips
                  urls={one.urls}
                  target={links(contact)}
                  except={items.keys}
                />
              </span>
            ))}
          </div>
        ) : null}
        {deadlineOf(task) === undefined || task.state === "done" ? null : (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">期限</span>
            {clockText(deadlineOf(task)!)} · {dueWords(deadlineOf(task)!, now)}
            {task.plan.deadline === undefined ? "（後続タスクの期限から）" : ""}
            {task.plan.risk === undefined
              ? ""
              : ` · ${RISK_WORDS[task.plan.risk]}`}
          </div>
        )}
        {task.request === undefined ? null : (
          <article className="orchestrator-entry" data-role="person">
            <div className="orchestrator-entry-byline">
              あなた · リクエスト
              <span className="orchestrator-entry-time">
                {span(now - task.request.at)} 前
                {task.request.sentAt === undefined ? " · 送信待ち" : ""}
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
        {task.bugReports === undefined ? null : (
          <BugReports
            reports={task.bugReports}
            now={now}
            place="page"
            body={(markdown) => (
              <QuestionBody
                markdown={markdown}
                places={places}
                linkTarget={links(undefined)}
              />
            )}
          >
            {/* Under each, as an escalation's answer is under it: its
                special actions as quick replies, over the task's bar. */}
            {(report) => (
              <InstructComposer task={task} actions={bugActions(report)} />
            )}
          </BugReports>
        )}
        {questions.map((one) => (
          <ReportCard
            key={one.id}
            kind="escalation"
            id={one.id}
            title={one.title}
            place="page"
            at={one.question.at}
            now={now}
            refs={
              one.links.length === 0 ? undefined : (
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
              )
            }
            cause={<CauseLine escalation={one} />}
            body={
              <QuestionBody
                markdown={one.question.markdown}
                places={places}
                linkTarget={links(one.agentId)}
              />
            }
          >
            <AnswerComposer escalation={one} onAnswered={onAnswered} />
          </ReportCard>
        ))}
        {task.done === undefined ? null : (
          <div className="orchestrator-closed-note">
            完了 {span(now - task.done.at)} 前
            {task.done.note === undefined ? "" : ` — ${task.done.note}`}
          </div>
        )}
        {questions.length === 0 &&
        task.bugReports === undefined &&
        task.state !== "done" ? (
          <div className="orchestrator-closed-note">
            {task.state === "waiting"
              ? "先行するタスクやゲートを待っています。それらが完了すると実行できます。"
              : task.state === "unread"
                ? "カードをまだ GitHub から読み込んでいません。あなたの言葉は届きますが、読み込むまで DevHub からは何も伝えません。"
                : "このタスクは進行中です。あなたの判断が必要になると、ここに質問が表示されます。"}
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

/** A task's Issue and its pull requests, as the shared rows (`ItemRow.tsx`). */
function ItemRows({
  task,
  agentId,
}: {
  readonly task: TaskWire;
  /** The Agent it is about, over the task's own (`taskLinkTarget`). */
  readonly agentId?: string;
}) {
  const links = useTaskLinks(task);
  const menuFor = useItemMenus(links(agentId));
  const { issue, pulls } = taskItems(task);
  return (
    <ItemRowsView
      issues={issue === undefined ? [] : [issue]}
      pulls={pulls}
      nested
      menuFor={menuFor}
    />
  );
}

/** A row's click, Enter and right-click menu: the item in DevHub's browser. */
function useItemMenus(target?: LinkTarget): (url: string) => ItemRowMenu {
  const reportFailure = useAgentsPart("reportFailure");
  const bridge = shellBridge();
  return (url) => ({
    open: () => {
      void bridge.openLink(url, target).catch(reportFailure);
    },
    ...linkMenuHandlers(
      () =>
        urlMenu(url, {
          openLink: (link, where) => bridge.openLink(link, target, where),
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
  const bridge = shellBridge();
  // The conversation's link menu: the two browsers, Copy Link (`linkMenu.ts`).
  const menu = linkMenuHandlers(
    () =>
      urlMenu(link, {
        openLink: (url, where) => bridge.openLink(url, target, where),
        copyText: (text) => bridge.copyText(text),
      }),
    (request) => bridge.showContextMenu(request),
    reportFailure,
  );
  return (
    <button
      type="button"
      className="orchestrator-chip is-link"
      // One name on the chip: its label, else its reference; the other,
      // with the URL, on hover.
      title={label === undefined ? link : `${linkLabel(link)} — ${link}`}
      onClick={() => {
        void bridge.openLink(link, target).catch(reportFailure);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {label ?? linkLabel(link)}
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
      aria-label={`ワークスペース ${jump.label}`}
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
        <h2>Orchestrator は停止中です</h2>
        <dl>
          <dt>フォルダ</dt>
          <dd>{root === undefined ? "未設定" : <code>{root}</code>}</dd>
          <dt>実行</dt>
          <dd>Claude Code{model === undefined ? "" : ` (${model})`}</dd>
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
            void shellBridge()
              .startOrchestrator()
              .catch(reportFailure)
              .finally(() => {
                setStarting(false);
              });
          }}
        >
          {starting ? "開始中…" : "Orchestrator を開始"}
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
  if (task.state === "done") return undefined;
  return task.plan.deadline?.at ?? task.plan.latestFinish?.at;
}

const RISK_WORDS: Readonly<
  Record<NonNullable<TaskWire["plan"]["risk"]>, string>
> = {
  overdue: "期限超過",
  late: "間に合わない",
  behind: "遅れ気味",
  scope_conflict: "範囲の衝突",
};
