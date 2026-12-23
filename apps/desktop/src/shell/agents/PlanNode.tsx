/**
 * A node of the plan's diagram: a task's, a button with its pin beside it,
 * or a gate's.
 */

import { clockTime } from "../../model/clockTime";
import type { ComponentProps, CSSProperties, RefObject } from "react";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import { primaryAgent } from "../../model/boardReading";
import { agentStatusWord, type AgentStatus } from "../../model/agentStatus";
import { CLOSING_WORD } from "../../model/stoppedAgent";
import { PlaceChip } from "../components/PlaceChip";
import {
  agentStatus,
  StatusMark,
  TROUBLE_STOPPED_WORD,
  troubleStopped,
} from "../components/StatusMark";
import { LingeringList } from "../motion";
import { useAgentsPart } from "./AgentsContext";
import type { GraphLinesHandle } from "./GraphLines";
import {
  checkWords,
  gateTooltip,
  nodeFlags,
  NodeState,
  nodeStateWords,
  workflowStep,
} from "./NodeState";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  RIPPLE_MS,
  type GraphNode,
} from "./planGraph";
import { runsTold } from "./TaskAgents";
import { PinToggle } from "./TaskHead";
import { taskMenuHandlers } from "./taskMenu";

export function PlanNode({
  node,
  task,
  now,
  open,
  ripple,
  lines,
  onToggle,
  drag,
  movable,
}: {
  readonly node: GraphNode;
  /** Its task; a gate has none. */
  readonly task: TaskWire | undefined;
  readonly now: number;
  /** Its popover is open over the diagram. */
  readonly open: boolean;
  /** Awaiting an answer: the delay its ripple starts at (`rippleDelay`). */
  readonly ripple: string | undefined;
  /** The diagram's lines, told when it is pointed at or focused. */
  readonly lines: RefObject<GraphLinesHandle | null>;
  /** Every node opens its popover: the node again closes it. */
  readonly onToggle: () => void;
  /** A task's press, and its drag in the priority order (`useGraphPriorityDrag`). */
  readonly drag: ComponentProps<"button"> | undefined;
  /** It has others to be moved among. */
  readonly movable: boolean;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const flags = nodeFlags(node, now);
  const main = task === undefined ? undefined : primaryAgent(task);
  // The card's state turns: what an Agent at work would say.
  const turning =
    node.state === "processing" &&
    node.queued !== true &&
    !troubleStopped(task);
  const body = (
    <>
      <span className="orchestrator-node-head">
        <span className="orchestrator-node-id">{node.label}</span>
        {/* Its agents' work states, as the sidebar draws them: seen
                  here without opening it (the popover's pills jump). At work
                  is the task's 処理中, drawn once by its state. */}
        {(task?.agents ?? []).map((one) => {
          const status = nodeAgentStatus(one.status, turning);
          return one === main || !one.live || status === undefined ? null : (
            <span
              key={one.agentId}
              className="orchestrator-node-agent"
              title={`${one.name}: ${agentStatusWord(status)}`}
            >
              <StatusMark
                status={agentStatus(status)}
                word={agentStatusWord(status)}
              />
            </span>
          );
        })}
        <NodeState
          state={node.state}
          queued={node.queued === true}
          words={nodeStateWords(node)}
          task={task}
        />
        {/* Its workflow's step, quiet after the state: it gives
                  way first where the line is short. */}
        {workflowStep(task) === undefined ? null : (
          <span
            className="orchestrator-node-step"
            title={`工程: ${workflowStep(task) ?? ""}`}
          >
            {workflowStep(task)}
          </span>
        )}
        {/* The facts beside the state: held for a run slot, tried
                  again after a failure. */}
        <LingeringList>
          {flags.map((one) => (
            <span key={one.word} className="mac-flag" title={one.title}>
              {one.word}
            </span>
          ))}
        </LingeringList>
      </span>
      <span className="orchestrator-node-title">{node.title}</span>
      {node.kind === "task" ? (
        // Its main agent, as a pill: not a button in a button (the
        // popover's pills jump). No date: it is DevHub's own guess. With
        // none, the title has the line (planGraph.css).
        main === undefined ? null : (
          <span className="orchestrator-node-meta">
            <PlaceChip
              kind="agent"
              size="small"
              status={nodeAgentStatus(main.status, turning)}
              // Too small for more than the name: what it
              // runs on is said here.
              title={`${
                main.status === undefined
                  ? main.name
                  : `${main.name}: ${main.closing === true ? CLOSING_WORD : agentStatusWord(main.status)}`
              }${runsTold(main.runs)}`}
            >
              <span className="mac-place-chip-name">{main.name}</span>
            </PlaceChip>
          </span>
        )
      ) : node.check === undefined ? (
        <span className="orchestrator-node-meta">
          {node.by === undefined ? "" : `担当: ${node.by}`}
        </span>
      ) : (
        // DevHub cannot check it: when it was last checked, and the next.
        <span className="orchestrator-node-meta" data-check="">
          {checkWords(node.check, now, (at) => clockTime(at, now))}
        </span>
      )}
    </>
  );
  const style = {
    width: NODE_WIDTH,
    height: NODE_HEIGHT,
    // A task's node is placed by its slot (below), a gate by itself.
    ...(node.taskId === undefined ? { left: node.x, top: node.y } : {}),
    ...(ripple !== undefined
      ? {
          "--ripple-delay": ripple,
          "--ripple-beat": `${String(RIPPLE_MS)}ms`,
          // The ripple ends 8px out on every side (planGraph.css).
          "--ripple-x": 1 + 16 / NODE_WIDTH,
        }
      : {}),
  } as CSSProperties;
  // Pointed at or focused (the keyboard too): its lines drawn out.
  const lit = () => {
    lines.current?.light(node.ref);
  };
  const unlit = () => {
    lines.current?.dim(node.ref);
  };
  const light = {
    onMouseEnter: lit,
    onMouseLeave: unlit,
    onFocus: lit,
    onBlur: unlit,
  };
  const label = `${node.label} ${node.title}: ${[troubleStopped(task) ? TROUBLE_STOPPED_WORD : nodeStateWords(node), ...flags.map((one) => one.word), ...(node.check === undefined ? [] : [checkWords(node.check, now, (at) => clockTime(at, now))])].join("、")}`;
  const menu =
    task === undefined ? undefined : taskMenuHandlers(task, reportFailure);
  return task === undefined ? (
    <div
      className="orchestrator-node"
      data-state={node.state}
      style={style}
      // A gate is not a place to go: its details open over it.
      role="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label}
      title={gateTooltip(node, now)}
      tabIndex={0}
      data-ref={node.ref}
      {...light}
      onClick={onToggle}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onToggle();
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
      className="orchestrator-node-slot"
      data-pinned={node.pinned}
      style={{
        left: node.x,
        top: node.y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
      }}
    >
      <button
        type="button"
        className="orchestrator-node"
        data-task-id={task.id}
        data-state={node.state}
        data-queued={node.queued}
        data-pinned={node.pinned}
        style={style}
        aria-label={label}
        data-ref={node.ref}
        {...light}
        aria-haspopup="dialog"
        aria-expanded={open}
        {...drag}
        onContextMenu={menu?.onContextMenu}
        onKeyDownCapture={menu?.onKeyDown}
      >
        {body}
        {movable ? (
          <span className="orchestrator-priority-grip" aria-hidden="true">
            <span />
          </span>
        ) : null}
      </button>
      <PinToggle task={task} className="orchestrator-node-pin" />
    </div>
  );
}

/**
 * An Agent's status as a node's card draws it. At work while the card's
 * state turns (処理中, `taskStateOf`: a member's run) it is that same fact,
 * so the Agent stands by its glyph and the card has one spinner; every
 * other status is its own mark.
 */
function nodeAgentStatus(
  status: AgentStatus | undefined,
  turning: boolean,
): AgentStatus | undefined {
  return status === undefined || (turning && status === "working")
    ? undefined
    : status;
}
