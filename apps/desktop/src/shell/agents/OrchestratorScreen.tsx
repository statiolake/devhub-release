/**
 * The Orchestrator's board: the plan drawn as a diagram (`planGraph.ts`),
 * and a task opened from a node pushed over it, a navigation stack
 * (`navStack.ts`).
 *
 * It is a page in the first pane of the locked tab of the Orchestrator
 * row's Workspace; the leader's own pane, an ordinary Agent pane, is the
 * tab's other one (`docs/orchestrator.md`, `docs/decisions/layout.md`).
 *
 * The pages read `OrchestratorBoardWire` — the tasks and the plan — and
 * writes one thing: the person's answer to a task's open question
 * (`answerEscalation`), the only door an answer has. A question is drawn with
 * the conversation's own Markdown renderer — code, math, Mermaid, SVG — so
 * what the orchestrator wrote looks the way it would in a chat answer. See
 * `docs/orchestrator.md`.
 */

import { commandTitle } from "../../model/commands";
import type { TaskId } from "../../model/orchestrationIds";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { TaskAgentWire, TaskWire } from "../../ipc/orchestratorBoard";
import type {
  AppSnapshotWire,
  OrchestratorViewStateWire,
} from "../../ipc/appShell";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { usePageDrop } from "../pageDrops/registry";
import { agentFiles } from "../pageDrops/agentDrop";
import { runCommandLine } from "../window/runCommandLine";
import { useNavStack } from "./navStack";
import { useModeStatus } from "./OrchestratorDelivery";
import { useStatusItems } from "../statusBar/registry";
import { RequestComposer } from "./OrchestratorRequest";
import { MemoryEditor } from "./OrchestratorMemoryEditor";
import { useBoardDrafts } from "./boardDrafts";
import { picturesOver } from "../draftPictures";
import { githubStatus } from "./OrchestratorGitHub";
import { useNow } from "../useNow";
import { GraphSummary } from "./OrchestratorSummary";
import { OffscreenAnswers } from "./OrchestratorOffscreen";
import {
  taskView,
  useEntryState,
  usePaneView,
  useStackHistory,
} from "./orchestratorHistory";
import { EndedConversation } from "./EndedConversation";
import { memory, releaseOrchestratorMemory } from "./orchestratorMemory";
import { NO_TASK_COMMANDS, TaskCommands } from "./TaskEntries";
import { openQuestions } from "./taskQuestion";
import { LinkWorkspaces } from "./taskPlaces";
import { Lingers } from "../motion";
import type { CommandId } from "../../model/commands";
import { GRAPH, TASK } from "./BackButton";
import { OpenEnded } from "./TaskAgents";
import { PlanGraphView } from "./PlanGraphView";
import { useGraphPopover } from "./useGraphPopover";
import { TaskView } from "./TaskPage";

/**
 * The board: its tools over the plan's diagram, a task's page pushed over
 * that. A page of the Orchestrator row's Workspace, in the first pane of
 * its locked tab (`PageApp`); before that Workspace is open, beside Start
 * (`AgentsApp`).
 */
export function OrchestratorBoard({
  snapshot,
  shown = true,
  mayRun,
}: {
  /** Whether a command may be run here; absent: every one (`isPhoneCommand` on the phone). */
  readonly mayRun?: (command: CommandId) => boolean;
  readonly snapshot: AppSnapshotWire;
  /** False while its pane is kept but not on screen. */
  readonly shown?: boolean;
}) {
  const board = useAgentsPart("board");
  // A drop on the board's page goes as on an Agent's: files from the OS
  // asked about first, a copy made in the Workspace of the task whose
  // composer takes it (`pageDrops/agentDrop.ts`, `DropInput.workspaceId`).
  usePageDrop({
    files: agentFiles({
      workspaceId: undefined,
      place: (workspace, paths, canAttach) =>
        shellBridge().placeDroppedFiles(workspace, paths, canAttach),
    }),
  });
  // What a finished task left in the pane's memory goes as the board stops
  // showing it:
  // main tells the person what went unsent with it (`leftUnsent.ts`).
  const kept = useBoardDrafts();
  useEffect(() => {
    if (!kept) return;
    picturesOver(releaseOrchestratorMemory(board));
  }, [board, kept]);
  const section = useRef<HTMLElement>(null);
  // A task's ended agent's conversation, over the board while it is read.
  const [ended, setEnded] = useState<EndedOver>();
  const closeEnded = useCallback(() => {
    setEnded(undefined);
    section.current?.focus();
  }, []);
  // What the board says of the whole page is in the window's status bar:
  // the run mode and GitHub on the right (the counts are the graph's), and
  // the one command for coming back to work.
  const mode = useModeStatus(board, useAgentsPart("usageLimits"));
  const github = useAgentsPart("githubStatus");
  useStatusItems("orchestrator", [
    mode,
    githubStatus(github, board.orchestratorAgentId),
    {
      id: "orchestrator.recheck",
      side: "right",
      order: 2,
      text: commandTitle("orchestrator_recheck"),
      tooltip:
        "作業を再開するとき: エージェントが上げたエスカレーションをすべて取り下げて上げた者に状況を確かめ直させ、計画を見直させる。まだ必要なものは上げ直される。",
      press: () => {
        runCommandLine("orchestrator_recheck");
      },
    },
  ]);
  return (
    <section
      ref={section}
      className="orchestrator-board"
      aria-label="Orchestrator のボード"
      // Focusable from script, so the keys can be put on the board itself
      // when nothing on it had them.
      tabIndex={-1}
    >
      <RequestComposer
        onSend={(text) => shellBridge().sendOrchestratorRequest(text)}
        onClose={() => section.current?.focus()}
      />
      <MemoryEditor
        memory={board.memory}
        onClose={() => section.current?.focus()}
      />
      <StackPage
        pane={section}
        snapshot={snapshot}
        onScreen={shown}
        onOpenEnded={setEnded}
        mayRun={mayRun}
      />
      <Lingers>
        {ended === undefined ? null : (
          <EndedConversation
            key={ended.agent.agentId}
            agent={ended.agent}
            under={ended.under}
            onClose={closeEnded}
            onResumed={() => {
              setEnded(undefined);
            }}
          />
        )}
      </Lingers>
    </section>
  );
}

/** The page under a task's page and a popover: the diagram. */
const UNDER = { kind: "graph" } as const;

/**
 * The task whose page the pane is told to show, if it is still there to
 * show. One done since it was last drawn (`memory.drawn`) lands on the
 * diagram.
 */
function restoredTask(
  all: readonly TaskWire[],
  told: OrchestratorViewStateWire | undefined,
): TaskWire | undefined {
  if (told?.view.kind !== "task") return undefined;
  const { id } = told.view;
  const found = all.find((one) => one.id === id);
  return found?.state.kind === "done" &&
    memory.drawn?.id === id &&
    !memory.drawn.done
    ? undefined
    : found;
}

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

/** An ended agent's conversation being read, and what it is over. */
interface EndedOver {
  readonly agent: TaskAgentWire;
  readonly under: string;
}

/**
 * The plan's diagram with a task's full page pushed over it: 開く in a
 * node's popover (or a `devhub:` link) pushes the task's view (`TaskView`)
 * — its questions and composers, its agents to go to — as a place in Back
 * and Forward; its way back, Esc or an answer sent goes back up to the diagram
 * and the popover it was opened from.
 */
function StackPage({
  pane,
  snapshot,
  onScreen,
  onOpenEnded,
  mayRun,
}: {
  /** Whether a command may be run here; absent: every one (`isPhoneCommand` on the phone). */
  readonly mayRun?: (command: CommandId) => boolean;
  readonly pane: RefObject<HTMLElement | null>;
  readonly snapshot: AppSnapshotWire;
  /** False while the board is kept but not on screen. */
  readonly onScreen: boolean;
  /** A task's ended agent was pressed, on the diagram or on a task's page. */
  readonly onOpenEnded: (ended: EndedOver) => void;
}) {
  const board = useAgentsPart("board");
  const dispatch = useAgentsPart("dispatch");
  const workspaces = useSameShape(snapshot.workspaces);
  const taskCommands = useSameShape(snapshot.taskCommands ?? NO_TASK_COMMANDS);
  // A board kept but hidden draws no age: its clock stands.
  const now = useNow(30_000, onScreen);
  const under = useRef<HTMLDivElement>(null);
  const all = board.tasks;
  const told = usePaneView(snapshot);
  // Where the pane was left: that task, again — unless it has gone, or was
  // done since, and then the page.
  const [initial] = useState(() => restoredTask(all, told));
  const stack = useNavStack<TaskWire>(
    pane,
    (task) =>
      // The popover it was opened from comes back with the diagram, and has
      // taken the keys itself: Escape again closes it.
      document.activeElement?.closest(".orchestrator-graph-popover") == null
        ? under.current?.querySelector<HTMLElement>(
            `[data-task-id="${String(task.id)}"]`,
          )
        : undefined,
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
    told,
    dispatch,
    viewOf: (task) => taskView(task.id),
    under: UNDER,
    find: (view) =>
      view.kind === "task" ? all.find((one) => one.id === view.id) : undefined,
  });
  // The model put the pane on a task that is not there to show: the page,
  // written over that entry.
  useEffect(() => {
    const said = told?.view;
    if (said?.kind === "task" && initial === undefined)
      void dispatch({
        type: "show_orchestrator_view",
        view: UNDER,
      }).catch(() => undefined);
    // Once, on mount, against the view it mounted on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The page's scroll, as each entry left it.
  useEntryState(snapshot.historyEntry, under);
  const { pop, backTo, openPop, closePop, backPop, closePopAnswered } =
    useGraphPopover(told, dispatch);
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
  // How the task was when it was last drawn, for `restoredTask`.
  const openId = nav === "push" ? open?.id : undefined;
  const openDone = open?.state.kind === "done";
  useEffect(() => {
    memory.drawn =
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
  const openEnded = useCallback(
    (agent: TaskAgentWire) => {
      onOpenEnded({ agent, under: reading ? TASK : GRAPH });
    },
    [onOpenEnded, reading],
  );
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
    (taskId: TaskId) => {
      const task = allNow.current.find((one) => one.id === taskId);
      if (task !== undefined && openQuestions(task).length > 1) return;
      close(task);
    },
    [close],
  );
  return (
    <LinkWorkspaces.Provider value={workspaces}>
      <TaskCommands.Provider value={taskCommands}>
        <OpenEnded.Provider value={openEnded}>
          <div
            className="orchestrator-stage"
            data-nav={nav}
            data-arrived={arrived}
            data-restored={restored ? "true" : undefined}
            role="group"
            aria-label={GRAPH}
          >
            <div
              ref={under}
              className="orchestrator-layer orchestrator-graph"
              data-layer="under"
              inert={reading}
              aria-hidden={reading ? true : undefined}
            >
              <GraphSummary board={board} graph={under} />
              <PlanGraphView
                board={board}
                now={now}
                onFocusAgent={focusAgent}
                onFocusWorkspace={focusWorkspace}
                onOpenTask={openTask}
                workspaces={workspaces}
                pop={reading ? undefined : pop}
                onPop={openPop}
                backTo={backTo}
                onBackPop={backPop}
                onClosePop={closePop}
                onClosePopAnswered={closePopAnswered}
                entry={snapshot.historyEntry}
                mayRun={mayRun}
              />
            </div>
            <OffscreenAnswers graph={under} hidden={reading} />
            {open === undefined ? null : (
              <TaskView
                key={open.id}
                task={open}
                now={now}
                leaving={!reading}
                orchestratorFolder={board.start.root}
                workspaces={workspaces}
                onBack={back}
                onAnswered={answered}
                onFocusAgent={focusAgent}
                onFocusWorkspace={focusWorkspace}
              />
            )}
          </div>
        </OpenEnded.Provider>
      </TaskCommands.Provider>
    </LinkWorkspaces.Provider>
  );
}
