/**
 * What an Agent's own session runs now. Its subagents' calls are theirs, not
 * its own.
 */

import { isRunning, ranInBackground, isOwnEntry } from "./conversation.js";
import type { RunningTask, TranscriptEntry } from "./conversation.js";
import { calledFor } from "./devhubEscalation.js";
import { lineTo } from "./cutText.js";

const TITLE_CHARS = 120;

export interface RunningWork {
  /** The call's entry, or the CLI's own name for the task. */
  readonly id: string;
  readonly where: "foreground" | "background";
  readonly title: string;
}

export function runningWork(
  entries: readonly TranscriptEntry[],
  backgroundTasks: readonly RunningTask[],
): readonly RunningWork[] {
  return [
    ...entries.flatMap((one): RunningWork[] =>
      isRunning(one) && isOwnEntry(one) && !ranInBackground(one)
        ? [
            {
              id: one.id,
              where: "foreground",
              title: lineTo(calledFor(one), TITLE_CHARS),
            },
          ]
        : [],
    ),
    ...backgroundTasks.flatMap((task): RunningWork[] =>
      task.ended === true
        ? []
        : [
            {
              id: task.id,
              where: "background",
              title: lineTo(task.title, TITLE_CHARS),
            },
          ],
    ),
  ];
}
