/**
 * How a task or a gate stands, in marks and words: the same on its node, in
 * a popover and on the task's page.
 */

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
import { dateTime } from "../../model/clockTime";

/** A node's state in words: a task's by the one function, with its number. */
export function nodeStateWords(node: {
  readonly state: GraphNodeState;
  readonly place?: TaskWire["state"];
}): string {
  if (node.state === "gate") return GATE_WORD;
  if (node.state === "none") return "";
  return node.place === undefined
    ? TASK_STATE_DISPLAY_WORDS[node.state]
    : taskStateDisplayWords(node.place);
}

/**
 * A task's or a gate's state, as the status primitive says it: its mark
 * and its word. 処理中 held for a run slot (`TaskWire.queued`) is still
 * 処理中 in words, and its mark is the held one, so what runs now is the
 * only thing that turns.
 */
export function NodeState({
  state,
  queued,
  words,
  task,
}: {
  readonly state: GraphNodeState | "done";
  readonly queued: boolean;
  readonly words: string;
  /** The task it is the state of: stopped on a trouble, it says so. */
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

/**
 * The step of its workflow a task is at, by the name the flow gives it;
 * none when it is on no flow or matches no step of it.
 */
export function workflowStep(task: TaskWire | undefined): string | undefined {
  const reading = task?.workflow?.reading;
  return reading?.kind === "matched" ? reading.state.name : undefined;
}

/**
 * The mark of a 処理中 task held for a member's run slot
 * (`TaskWire.queued`), beside its state in the task's view, as the node's
 * flag says it (`nodeFlags`).
 */
export function QueuedMark() {
  return (
    <span className="mac-flag" title={QUEUED_TITLE}>
      {QUEUED_WORDS}
    </span>
  );
}

/**
 * A node's flags, as its card and a popover's lists say them: held for a
 * run slot (`TaskWire.queued`; its state stays 処理中), and what DevHub
 * failed to do for it, with when it is tried again (`TaskWire.retry`).
 * Deadlines and everything derived from them are the leader's data and
 * drawn nowhere.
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
 * A gate's checks in words, `確認 10:12 → 次回 10:42`, wherever they are said:
 * `at` is how a moment is, and `noted` says what the last one found too.
 */
export function checkWords(
  check: NonNullable<GraphNode["check"]>,
  now: number,
  at: (moment: number) => string,
  noted = false,
): string {
  const { last, nextAt } = check;
  const note = noted && last !== undefined ? `「${last.note}」` : "";
  const said = last === undefined ? "未確認" : `確認 ${at(last.at)}${note}`;
  if (nextAt === undefined) return said;
  return `${said} → 次回 ${nextAt <= now ? "確認待ち" : at(nextAt)}`;
}

/** A gate's whole say, on hover: who, when expected, its checks. */
export function gateTooltip(node: GraphNode, now: number): string | undefined {
  if (node.kind !== "gate") return undefined;
  return [
    node.title,
    ...(node.by === undefined ? [] : [`担当: ${node.by}`]),
    ...(node.check === undefined
      ? []
      : [checkWords(node.check, now, dateTime, true)]),
  ].join("\n");
}
