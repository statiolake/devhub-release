import { standingOn } from "../../ipc/boardReading";
import type { EscalationWire, TaskWire } from "../../ipc/orchestratorBoard";

import { answerSubject, type AnswerSubject } from "./orchestratorMemory";
import { useReducer } from "react";

/** Oldest first; none while a trouble stands there (`whatStands`). */
export function openQuestions(task: TaskWire): readonly EscalationWire[] {
  return standingOn(task).escalations;
}

export function answeredNow(task: TaskWire): AnswerSubject | undefined {
  return answerSubject(task, openQuestions(task)[0]);
}

/**
 * `answeredNow`, drawn again when the person sends, discards or puts aside an
 * answer (`settled`): the only moves of it that are not an update of the board.
 */
export function useAnswerSubject(task: TaskWire): {
  readonly subject: AnswerSubject | undefined;
  readonly settled: () => void;
} {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  return {
    subject: answeredNow(task),
    settled: redraw,
  };
}
