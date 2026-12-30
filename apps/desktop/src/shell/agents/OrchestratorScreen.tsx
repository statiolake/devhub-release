/**
 * The Orchestrator's board (`docs/orchestrator.md`, "The screen: the board and
 * the leader"): the plan drawn as a diagram (`planGraph.ts`), and a task opened
 * from a node pushed over it (`navStack.ts`).
 *
 * It writes one thing: the person's answer to a task's open question
 * (`answerEscalation`), the only door an answer has.
 */

import { RECHECK_DOES } from "../../model/ruleCards";
import { GRAPH_VIEW } from "../../model/orchestratorView";
import { useSameShape } from "../useSameShape";
import { goTo } from "../../model/intents";
import type { AgentId, TaskId, WorkspaceId } from "../../model/ids";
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
import { type EndedOver, EndedConversation } from "./EndedConversation";
import { releaseOrchestratorMemory } from "./orchestratorMemory";
import { NO_TASK_COMMANDS, TaskCommands } from "./TaskEntries";
import { openQuestions } from "./taskQuestion";
import { LinkWorkspaces } from "./taskPlaces";
import { Lingers } from "../motion";
import { commandTitle, type MayRun } from "../../model/commands";
import { GRAPH, TASK } from "./BackButton";
import { OpenEnded } from "./TaskAgents";
import { PlanGraphView } from "./PlanGraphView";
import { useGraphPopover } from "./useGraphPopover";
import { TaskView } from "./TaskPage";

/**
 * A page of the Orchestrator row's Workspace, in the first pane of its locked
 * tab (`PageApp`); before that Workspace is open, beside Start (`AgentsApp`).
 */
export function OrchestratorBoard({
  snapshot,
  shown = true,
  mayRun,
}: {
  readonly mayRun?: MayRun;
  readonly snapshot: AppSnapshotWire;
  /** False while its pane is kept but not on screen. */
  readonly shown?: boolean;
}) {
  const board = useAgentsPart("board");
  // As on an Agent's page; a copy is made in the Workspace of the task whose
  // composer takes the files (`DropInput.workspaceId`).
  usePageDrop({
    files: agentFiles({
      workspaceId: undefined,
      bridge: shellBridge(),
    }),
  });
  // What a finished task left in the pane's memory goes as the board stops
  // showing it; main says what went unsent (`leftUnsent.ts`).
  const kept = useBoardDrafts();
  useEffect(() => {
    if (!kept) return;
    picturesOver(releaseOrchestratorMemory(board));
  }, [board, kept]);
  const section = useRef<HTMLElement>(null);
  const [ended, setEnded] = useState<EndedOver>();
  const closeEnded = useCallback(() => {
    setEnded(undefined);
    section.current?.focus();
  }, []);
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
      tooltip: `作業を再開するとき: ${RECHECK_DOES}。`,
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

/** If it is still there to show. */
function taskShownBy(
  all: readonly TaskWire[],
  view: OrchestratorViewStateWire["view"] | undefined,
): TaskWire | undefined {
  return view?.kind === "task"
    ? all.find((one) => one.id === view.id)
    : undefined;
}

/**
 * The plan's diagram with a task's full page pushed over it, a place in Back
 * and Forward.
 */
function StackPage({
  pane,
  snapshot,
  onScreen,
  onOpenEnded,
  mayRun,
}: {
  readonly mayRun?: MayRun;
  readonly pane: RefObject<HTMLElement | null>;
  readonly snapshot: AppSnapshotWire;
  readonly onScreen: boolean;
  readonly onOpenEnded: (ended: EndedOver) => void;
}) {
  const board = useAgentsPart("board");
  const dispatch = useAgentsPart("dispatch");
  const workspaces = useSameShape(snapshot.workspaces);
  const taskCommands = useSameShape(snapshot.taskCommands ?? NO_TASK_COMMANDS);
  // Hidden, its clock stands.
  const now = useNow(30_000, onScreen);
  const under = useRef<HTMLDivElement>(null);
  const all = board.tasks;
  const told = usePaneView(snapshot);
  // Where the pane was left: that task, again — unless it has gone, and then
  // the page.
  const [initial] = useState(() => taskShownBy(all, told?.view));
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
  const {
    open: openTask,
    close,
    drop,
  } = useStackHistory<TaskWire>({
    stack,
    told,
    dispatch,
    viewOf: (task) => taskView(task.id),
    under: GRAPH_VIEW,
    find: (view) => taskShownBy(all, view),
  });
  // The model put the pane on a task that is not there to show: the page,
  // written over that entry.
  useEffect(() => {
    const said = told?.view;
    if (said?.kind === "task" && initial === undefined)
      void dispatch({
        kind: "show_orchestrator_view",
        view: GRAPH_VIEW,
      }).catch(() => undefined);
    // Once, on mount, against the view it mounted on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEntryState(snapshot.historyEntry, under);
  const popover = useGraphPopover(told, dispatch);
  // The task on the page over, as it was when it was opened; the board's
  // own copy of it is read live. It stays through a pop, so the view
  // slides out with what it showed.
  const live =
    shown === undefined ? undefined : all.find((one) => one.id === shown.id);
  const open = live ?? shown;
  // The entry a task leaving the board was is written over with the page.
  useEffect(() => {
    if (nav === "push" && shown !== undefined && live === undefined) drop();
  }, [nav, shown, live, drop]);
  // A deliberate move: a place in Back and Forward at once
  // (`NavigationReason`).
  const focusAgent = useCallback(
    (agentId: AgentId) => {
      void dispatch(goTo({ kind: "agent", agentId }));
    },
    [dispatch],
  );
  const focusWorkspace = useCallback(
    (workspaceId: WorkspaceId) => {
      void dispatch(goTo({ kind: "workspace", workspaceId }));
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
  // A task with another open question stays, on that question.
  //
  // Read through a ref, so a board update does not make the open task page draw
  // again for a new callback.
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
                {...popover}
                pop={reading ? undefined : popover.pop}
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
