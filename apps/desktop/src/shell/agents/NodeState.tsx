/**
 * How a task or a gate stands, in marks and words: the same on its node, in
 * a popover and on the task's page.
 */

import { stateIn } from "../../model/projectWorkflow";
import type { GraphNode, GraphNodeState } from "./planGraph";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import {
  QUEUED_TITLE,
  QUEUED_WORDS,
  TASK_STATE_DISPLAY_WORDS,
  taskStateDisplayWords,
  stateWhy,
  GATE_WORD,
} from "../../model/taskState";
import {
  StatusMark,
  taskStatus,
  TROUBLE_STOPPED_WORD,
  troubleStopped,
} from "../components/StatusMark";
import { retryMark, retryWords } from "../../model/failedAct";
import { clockTime, dateTime } from "../../model/clockTime";

export function nodeStateWords(
  node: Pick<GraphNode, "state" | "place">,
): string {
  if (node.state === "gate") return GATE_WORD;
  if (node.state === "none") return "";
  return node.place === undefined
    ? TASK_STATE_DISPLAY_WORDS[node.state]
    : taskStateDisplayWords(node.place);
}

/**
 * A task held for a run slot (`TaskWire.queued`) is still 処理中 in words; its
 * mark is the held one, so what runs now is the only thing that turns.
 */
export function NodeState({
  state,
  queued,
  words,
  task,
}: {
  readonly state: GraphNodeState;
  readonly queued: boolean;
  readonly words: string;
  readonly task: TaskWire | undefined;
}) {
  if (state === "none") return null;
  const stopped = troubleStopped(task);
  return (
    <StatusMark
      status={
        queued && state === "processing" ? "held" : taskStatus(state, stopped)
      }
      word={stopped ? TROUBLE_STOPPED_WORD : words}
      why={stopped ? undefined : task && stateWhy(task)}
      worded
    />
  );
}

export const stepWords = (step: string): string => `工程: ${step}`;

/** None when it is on no flow or matches no step of it. */
export function workflowStep(task: TaskWire | undefined): string | undefined {
  return stateIn(task?.workflow?.reading)?.name;
}

export function QueuedMark() {
  return (
    <span className="mac-flag" title={QUEUED_TITLE}>
      {QUEUED_WORDS}
    </span>
  );
}

/**
 * What DevHub failed to do for it is `TaskWire.retry`. No flag comes from a
 * deadline (`docs/design-language.md`, "Orchestrator plan").
 */
export function nodeFlags(
  node: GraphNode,
  now: number,
): readonly {
  readonly word: string;
  readonly title: string;
}[] {
  return [
    ...(node.queued === true
      ? [{ word: QUEUED_WORDS, title: QUEUED_TITLE }]
      : []),
    ...(node.retry === undefined
      ? []
      : [
          {
            word: retryMark(node.retry, now),
            title: retryWords(node.retry, now, "shown"),
          },
        ]),
  ];
}

/**
 * `確認 10:12 → 次回 10:42`: `whole` with the dates and what the last check
 * found, `short` on its node.
 */
export function checkWords(
  check: NonNullable<GraphNode["check"]>,
  now: number,
  how: "whole" | "short",
): string {
  const { last, nextAt } = check;
  const at = (moment: number) =>
    how === "whole" ? dateTime(moment) : clockTime(moment, now);
  const note = how === "whole" && last !== undefined ? `「${last.note}」` : "";
  const said = last === undefined ? "未確認" : `確認 ${at(last.at)}${note}`;
  if (nextAt === undefined) return said;
  return `${said} → 次回 ${nextAt <= now ? "確認待ち" : at(nextAt)}`;
}

export const byWords = (by: string): string => `担当: ${by}`;

export function gateTooltip(node: GraphNode, now: number): string | undefined {
  if (node.ref.kind !== "gate") return undefined;
  return [
    node.title,
    ...(node.by === undefined ? [] : [byWords(node.by)]),
    ...(node.check === undefined ? [] : [checkWords(node.check, now, "whole")]),
  ].join("\n");
}
