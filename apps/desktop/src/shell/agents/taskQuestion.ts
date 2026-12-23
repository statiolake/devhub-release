/**
 * What a task asks of the person now: its open questions, and the one its
 * composer answers.
 */

import type { EscalationWire, TaskWire } from "../../ipc/orchestratorBoard";
import { whatStands } from "../../model/forMaster";
import { answerSubject, type AnswerSubject } from "./orchestratorMemory";
import { useReducer } from "react";

/**
 * A task's open questions, oldest first: what stands on it for the master
 * (`whatStands`) — none while a trouble stands there.
 */
export function openQuestions(task: TaskWire): readonly EscalationWire[] {
  return whatStands(
    task.escalations.filter((one) => one.state === "open"),
    task.troubles ?? [],
  ).escalations;
}

/**
 * What a task's composer answers (`answerSubject`), drawn again when the
 * person sends, discards or puts aside an answer (`settled`): the only
 * moves of it that are not an update of the board.
 */
export function useAnswerSubject(task: TaskWire): {
  readonly subject: AnswerSubject | undefined;
  readonly settled: () => void;
} {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  return {
    subject: answerSubject(task, openQuestions(task)[0]),
    settled: redraw,
  };
}
