/**
 * A task's head, and its pin.
 */

import type { TaskWire } from "../../ipc/orchestratorBoard";
import { useAgentsPart } from "./AgentsContext";
import { shellBridge } from "../window/bridge";
import { useTaskLinks } from "./taskPlaces";
import { MaximizeIcon } from "../conversation/icons";
import { taskMenuHandlers } from "./taskMenu";
import { LinkedWords } from "./OrchestratorLinks";
import { workflowStep, stepWords } from "./NodeState";
import { named } from "../components/named";

/**
 * A task's pin, on its node's corner and in its head: pinned, its
 * deliveries and its start go as in full whatever the mode, past every
 * cap, and count toward them. Both turn it on and off the same way.
 */
export function PinToggle({
  task,
  className,
}: {
  readonly task: TaskWire;
  readonly className: "orchestrator-node-pin" | "orchestrator-popover-pin";
}) {
  const reportFailure = useAgentsPart("reportFailure");
  const pinned = task.pinned === true;
  const words = pinned ? "ピン留めを解除" : "ピン留め";
  return (
    <button
      type="button"
      className={`mac-icon-button ${className}`}
      data-size="small"
      aria-pressed={pinned}
      aria-label={words}
      title={`${words}: ピン留めしたタスクは、Orchestrator が Off や Saving でも、同時実行数の上限にかかわらず開始する。`}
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
 * A task's head, the same in its details over the diagram and on its page:
 * its number at the left, as on its node; its title; at the top right its
 * pin and, in the details, the button that shows the task whole (its
 * page). Nothing else: its state is on its node.
 */
export function TaskHead({
  task,
  level,
  onOpenTask,
}: {
  readonly task: TaskWire;
  /** The title's heading level: the page's, or the details'. */
  readonly level: "h2" | "h3";
  /** Shows the task whole; absent where it already is. */
  readonly onOpenTask?: (task: TaskWire) => void;
}) {
  const Title = level;
  const reportFailure = useAgentsPart("reportFailure");
  const links = useTaskLinks(task);
  return (
    <header
      className="orchestrator-task-head"
      onContextMenu={taskMenuHandlers(task, reportFailure).onContextMenu}
    >
      <span className="orchestrator-node-id">%{task.id}</span>
      <div className="orchestrator-task-heading">
        <Title className="orchestrator-task-title conversation-selectable">
          <LinkedWords text={task.title} target={links()} />
        </Title>
        {workflowStep(task) === undefined ? null : (
          <p className="orchestrator-task-step">
            {stepWords(workflowStep(task) ?? "")}
          </p>
        )}
      </div>
      <span className="orchestrator-task-actions">
        <PinToggle task={task} className="orchestrator-popover-pin" />
        {onOpenTask === undefined ? null : (
          <button
            type="button"
            className="mac-icon-button"
            data-size="small"
            data-open-task=""
            {...named("全体を表示")}
            onClick={() => {
              onOpenTask(task);
            }}
          >
            <MaximizeIcon />
          </button>
        )}
      </span>
    </header>
  );
}
