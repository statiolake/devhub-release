import { pressesControl } from "../../model/keyPress";
import type { ComponentProps, CSSProperties, RefObject } from "react";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import { memberAgent } from "../../ipc/boardReading";
import { agentStatusWord, type AgentStatus } from "../../model/agentStatus";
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
  byWords,
  stepWords,
} from "./NodeState";
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  RIPPLE_MS,
  type GraphNode,
} from "./planGraph";
import { AgentMark } from "./TaskAgents";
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
  /** A gate has none. */
  readonly task: TaskWire | undefined;
  readonly now: number;
  readonly open: boolean;
  /** Awaiting an answer: `rippleDelay`. */
  readonly ripple: string | undefined;
  readonly lines: RefObject<GraphLinesHandle | null>;
  readonly onToggle: () => void;
  /** A task's (`useGraphPriorityDrag`). */
  readonly drag: ComponentProps<"button"> | undefined;
  /** It has others to be moved among. */
  readonly movable: boolean;
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const flags = nodeFlags(node, now);
  const main = task === undefined ? undefined : memberAgent(task);
  // The card's state turns: what an Agent at work would say.
  const turning =
    node.state === "processing" &&
    node.queued !== true &&
    !troubleStopped(task);
  const body = (
    <>
      <span className="orchestrator-node-head">
        <span className="orchestrator-node-id">{node.label}</span>
        {/* Seen here without opening it. At work is the task's 処理中, drawn
            once by its state. */}
        {(task?.agents ?? []).map((one) => {
          const status = nodeAgentStatus(one.status, turning);
          return one === main || !one.live || status === undefined ? null : (
            <span
              key={one.agentId}
              className="orchestrator-node-agent"
              title={`${one.name}: ${agentStatusWord(status)}`}
            >
              <StatusMark
                status={agentStatus({ status })}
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
        {/* It gives way first where the line is short. */}
        {workflowStep(task) === undefined ? null : (
          <span
            className="orchestrator-node-step"
            title={stepWords(workflowStep(task) ?? "")}
          >
            {workflowStep(task)}
          </span>
        )}
        <LingeringList>
          {flags.map((one) => (
            <span key={one.word} className="mac-flag" title={one.title}>
              {one.word}
            </span>
          ))}
        </LingeringList>
      </span>
      <span className="orchestrator-node-title">{node.title}</span>
      {node.ref.kind === "task" ? (
        // Not a button in a button: the popover's pills jump. With none, the
        // title has the line (planGraph.css).
        main === undefined ? null : (
          <span className="orchestrator-node-meta">
            <AgentMark
              agent={main}
              status={nodeAgentStatus(main.status, turning)}
            />
          </span>
        )
      ) : node.check === undefined ? (
        <span className="orchestrator-node-meta">
          {node.by === undefined ? "" : byWords(node.by)}
        </span>
      ) : (
        <span className="orchestrator-node-meta" data-check="">
          {checkWords(node.check, now, "short")}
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
          "--ripple-y": 1 + 16 / NODE_HEIGHT,
        }
      : {}),
  } as CSSProperties;
  const lit = () => {
    lines.current?.light(node.key);
  };
  const unlit = () => {
    lines.current?.dim(node.key);
  };
  const light = {
    onMouseEnter: lit,
    onMouseLeave: unlit,
    onFocus: lit,
    onBlur: unlit,
  };
  const label = `${node.label} ${node.title}: ${[troubleStopped(task) ? TROUBLE_STOPPED_WORD : nodeStateWords(node), ...flags.map((one) => one.word), ...(node.check === undefined ? [] : [checkWords(node.check, now, "short")])].join("、")}`;
  const menu =
    task === undefined ? undefined : taskMenuHandlers(task, reportFailure);
  return task === undefined ? (
    <div
      className="orchestrator-node"
      data-state={node.state}
      style={style}
      role="button"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={label}
      title={gateTooltip(node, now)}
      tabIndex={0}
      data-ref={node.key}
      {...light}
      onClick={onToggle}
      onKeyDown={(event) => {
        const pressed = pressesControl(event);
        if (pressed === undefined) return;
        event.preventDefault();
        if (pressed === "press") onToggle();
      }}
    >
      {body}
    </div>
  ) : (
    // Side by side in one place: a button holds no other button.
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
        data-ref={node.key}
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

/** A card has one spinner (`docs/design-language.md`, "Orchestrator plan"). */
function nodeAgentStatus(
  status: AgentStatus | undefined,
  turning: boolean,
): AgentStatus | undefined {
  return status === undefined || (turning && status === "working")
    ? undefined
    : status;
}
