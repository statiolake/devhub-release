/**
 * The plan drawn as a diagram: its nodes (`PlanNode.tsx`), the lines between
 * them (`GraphLines.tsx`), and the popover of the one that is open.
 */

import type { GraphPop } from "./useGraphPopover";
import type { TaskPlacePresses } from "./TaskAgents";
import type { NodeText } from "../../model/plan";
import { clamp } from "../../model/clamp";
import { coarsePointer } from "../coarsePointer";
import { onResize } from "../onResize";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import type { AppSnapshotWire } from "../../ipc/appShell";
import { NODE_HEIGHT, NODE_WIDTH, planGraph, RIPPLE_MS } from "./planGraph";
import { useAgentsPart } from "./AgentsContext";
import { useGraphPriorityDrag } from "./graphPriorityDrag";
import { commandTitle, type MayRun } from "../../model/commands";
import { nameWithKeys } from "../../model/keybindings";
import { useKeysByLine } from "../model/keysByLine";
import { shellBridge } from "../window/bridge";
import { runCommandLine } from "../window/runCommandLine";
import { Empty } from "../components/shell/SurfaceState";
import { useGlide } from "../glide";
import { LingeringList, Lingers, useLingeringOne } from "../motion";
import { answerSubject } from "./orchestratorMemory";
import { openQuestions } from "./taskQuestion";
import { GraphLines, type GraphLinesHandle } from "./GraphLines";
import { PlanNode } from "./PlanNode";
import { GraphPopover } from "./GraphPopover";
import { GateDetails } from "./GateDetails";
import { TaskPopoverBody, type TaskOpens } from "./TaskPopover";

/**
 * The delay that puts a node's ripple in step with the page's clock, taken
 * once when it starts awaiting an answer (its ripple starts then), so every
 * node awaiting one ripples together, whenever it began.
 */
function rippleDelay(delays: Map<NodeText, string>, ref: NodeText): string {
  let delay = delays.get(ref);
  if (delay === undefined) {
    delay = `${String(-Math.round(performance.now() % RIPPLE_MS))}ms`;
    delays.set(ref, delay);
  }
  return delay;
}

/**
 * The グラフ page: the plan as a layered diagram (`planGraph.ts`) — the
 * roots on top, what depends on each below it, lines between. A task node
 * is a button that opens its task, as a question does; a gate is not a
 * place, and says who satisfies it.
 *
 * Drawn again only when what it shows changed: not for an app snapshot
 * that left the board and the Workspaces as they were.
 */
export const PlanGraphView = memo(function PlanGraphView({
  board,
  now,
  onFocusAgent,
  onFocusWorkspace,
  onOpenTask,
  workspaces,
  pop,
  openPop,
  backTo,
  backPop,
  closePop,
  closePopAnswered,
  entry,
  mayRun,
}: TaskPlacePresses &
  GraphPop & {
    /** Whether a command may be run here; absent: every one (`isPhoneCommand` on the phone). */
    readonly mayRun?: MayRun;
    readonly board: OrchestratorBoardWire;
    readonly now: number;
    /** A task shown whole: its page, pushed over the diagram. */
    readonly onOpenTask: TaskOpens["onOpenTask"];
    /** For a question's body: where its relative paths and pictures are. */
    readonly workspaces: AppSnapshotWire["workspaces"];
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
    (task, place) => {
      void shellBridge().moveOrchestratorTask(task, place).catch(reportFailure);
    },
  );
  const drop = priority.preview?.drop;
  useLayoutEffect(() => {
    const pane = fitBox.current?.closest<HTMLElement>(".orchestrator-graph");
    if (!pane) return undefined;
    if (!coarsePointer()) {
      setFit(1);
      return undefined;
    }
    const measure = () => {
      // The pane's room, less its padding and scrollbar gutter.
      const room = pane.clientWidth - 8;
      setFit(room <= 0 ? 1 : clamp(room / graph.width, MIN_FIT, 1));
    };
    measure();
    return onResize([pane], measure);
  }, [graph.width]);
  // A link inside a popover moves it, and remembers where from.
  const follow = useCallback(
    (ref: NodeText) => {
      openPop(ref, true);
    },
    [openPop],
  );
  const ripples = useRef(new Map<NodeText, string>());
  const lines = useRef<GraphLinesHandle>(null);
  const tasks = useMemo(
    () => new Map(board.tasks.map((one) => [one.id, one])),
    [board],
  );
  const popNode = graph.nodes.find((one) => one.ref === pop);
  const nodesByRef = useMemo(
    () => new Map(graph.nodes.map((one) => [one.ref, one])),
    [graph],
  );
  const popTask =
    popNode?.taskId === undefined ? undefined : tasks.get(popNode.taskId);
  // When the plan changes, a node that changes place glides there from
  // where it was seen, one that appears arrives, and one that leaves fades
  // where it was (`glide.ts`, `motion.tsx`).
  useGlide(
    canvas,
    ".orchestrator-node-slot, .orchestrator-graph-canvas > .orchestrator-node",
    (one) =>
      one.closest("[data-leaving]") !== null
        ? undefined
        : (one.dataset["ref"] ??
          one.querySelector<HTMLElement>("[data-ref]")?.dataset["ref"]),
    graph.nodes
      .map((one) => `${one.ref}@${String(one.x)},${String(one.y)}`)
      .join(),
  );
  // A plan that empties keeps its canvas, at the size it had, while its
  // last nodes leave; what says nothing is left comes after them.
  const size = useMemo(
    () => ({ width: graph.width, height: graph.height }),
    [graph.width, graph.height],
  );
  const box = useLingeringOne(graph.nodes.length === 0 ? undefined : size);
  if (box === undefined)
    return (
      <div className="orchestrator-graph-empty">
        <NoTasks
          off={board.off}
          asks={mayRun?.("orchestrator_request") !== false}
        />
      </div>
    );
  return (
    <div
      ref={fitBox}
      className="orchestrator-graph-fit"
      style={{ width: box.item.width * fit, height: box.item.height * fit }}
    >
      <div
        ref={canvas}
        className="orchestrator-graph-canvas"
        style={{
          width: box.item.width,
          height: box.item.height,
          ...(fit < 1
            ? { transform: `scale(${String(fit)})`, transformOrigin: "0 0" }
            : {}),
        }}
      >
        <GraphLines graph={graph} ref={lines} />
        <LingeringList>
          {graph.nodes.map((node) => {
            const task =
              node.taskId === undefined ? undefined : tasks.get(node.taskId);
            const answer = node.state === "answer";
            if (!answer) ripples.current.delete(node.ref);
            const toggle = () => {
              if (pop === node.ref) closePop();
              else openPop(node.ref);
            };
            return (
              <PlanNode
                key={node.ref}
                node={node}
                task={task}
                now={now}
                open={pop === node.ref}
                ripple={
                  answer ? rippleDelay(ripples.current, node.ref) : undefined
                }
                lines={lines}
                onToggle={toggle}
                drag={
                  task === undefined
                    ? undefined
                    : priority.forNode(task.id, toggle)
                }
                movable={task !== undefined && priority.canMove(task.id)}
              />
            );
          })}
        </LingeringList>
        {drop === undefined ? null : (
          <div
            className="orchestrator-priority-drop"
            aria-hidden="true"
            style={{
              left: drop.anchor.x,
              top:
                drop.anchor.y + ("before" in drop.place ? -7 : NODE_HEIGHT + 7),
              width: NODE_WIDTH,
            }}
          />
        )}
        <Lingers>
          {popNode === undefined ? null : (
            <GraphPopover
              key={popNode.ref}
              node={popNode}
              question={
                // The one its body answers (`TaskPopoverBody`).
                popTask === undefined
                  ? undefined
                  : answerSubject(popTask, openQuestions(popTask)[0])?.question
              }
              graph={graph}
              fit={fit}
              entry={entry}
              back={
                backTo === undefined
                  ? undefined
                  : {
                      to: nodesByRef.get(backTo),
                      go: backPop,
                    }
              }
              onClose={(focusNode) => {
                closePop();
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
                  now={now}
                  onMove={follow}
                />
              ) : popTask === undefined ? null : (
                <TaskPopoverBody
                  task={popTask}
                  now={now}
                  workspaces={workspaces}
                  orchestratorFolder={board.start.root}
                  onAnswered={closePopAnswered}
                  onFocusAgent={onFocusAgent}
                  onFocusWorkspace={onFocusWorkspace}
                  onOpenTask={onOpenTask}
                />
              )}
            </GraphPopover>
          )}
        </Lingers>
      </div>
    </div>
  );
});

/** The board with nothing on it, and the way to put something there. */
function NoTasks({
  off,
  asks,
}: {
  /** Why there is no board, if there is none. */
  readonly off: string | undefined;
  /** A request can be written here. */
  readonly asks: boolean;
}) {
  const keys = useKeysByLine();
  const label = commandTitle("orchestrator_request");
  if (off !== undefined)
    return <Empty title="タスクを表示できません" message={off} />;
  return (
    <Empty
      title="未完了のタスクはありません"
      {...(asks
        ? {
            message:
              "リクエストを書くと、リーダーがタスクにして進め、ここに表示されます。",
            actions: {
              quiet: {
                label,
                title: nameWithKeys(label, ["orchestrator_request"], keys),
                run: () => {
                  runCommandLine("orchestrator_request");
                },
              },
            },
          }
        : {})}
    />
  );
}

/** Least scale a diagram is drawn at to fit a touch device's width. */
const MIN_FIT = 0.5;
