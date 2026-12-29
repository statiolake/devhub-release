/** The tasks file's older versions: which conversion each takes, and what is said of it. */

import { TASKS_FILE_VERSION, tasksFromJson } from "../current/file.js";
import { unparsedRows } from "../current/ledger.js";
import { unparsedMemory } from "../current/memory.js";
import type { TasksFileRead } from "../read.js";
import { todaysForm } from "./records.js";
import {
  migrateTasksV1,
  migrateTasksV2,
  migrateTasksV3,
  migrateTasksV4,
  migrateTasksV5,
} from "./versions1to5.js";
import {
  migrateTasksV10,
  migrateTasksV6,
  migrateTasksV7,
  migrateTasksV8,
  migrateTasksV9,
} from "./versions6to10.js";

/** The line of a conversion: `what` it changed. */
const saidOf = (what: string): string =>
  `the tasks file was converted to version ${String(TASKS_FILE_VERSION)}: ${what}; the old file is copied aside before the converted one is written.`;

/** The file's version, converted to the current one (`readTasksFile`). */
export function convertedToCurrent(
  value: Record<string, unknown>,
  now: number,
): Omit<TasksFileRead, "setAside" | "ended"> {
  const version = value["version"];
  if (version === 1) {
    const converted = migrateTasksV1(value, now);
    return {
      file: converted.file,
      from: version,
      said: [
        saidOf(
          `the plan and the ledger: no stored status, ${String(converted.gates)} gates and ${String(converted.edges)} edges made from the 待機 tasks' waits, the tasks' notices and events rows of its standings`,
        ),
        ...converted.said,
      ],
    };
  }
  if (version === 2 || version === 3 || version === 4 || version === 5) {
    // Version 2: the tasks' notices become the ledger's rows
    // (`migrateTasksV2`); version 3: DevHub's own escalations become its
    // rows to the person (`migrateTasksV3`); version 4: what was kept for
    // the main leader becomes one-off rows (`migrateTasksV4`); version 5:
    // what the reader took from older shapes, and the answers kept as
    // events, are converted (`migrateTasksV5`).
    const v5 =
      version === 2
        ? migrateTasksV4(migrateTasksV3(migrateTasksV2(value)), now)
        : version === 3
          ? migrateTasksV4(migrateTasksV3(value), now)
          : version === 4
            ? migrateTasksV4(value, now)
            : value;
    const converted = migrateTasksV5(v5, now);
    return {
      file: converted.file,
      from: version,
      said: [
        version === 2
          ? saidOf(
              `the ledger: the tasks' notices and events are rows of its standings, DevHub's own escalations kept as escalations under their numbers, what was kept for the main leader its one-off rows, and the person's answers for the leader facts`,
            )
          : version === 3
            ? saidOf(
                `DevHub's own escalations are kept as escalations under their numbers, what was kept for the main leader its one-off rows, and the person's answers for the leader facts`,
              )
            : version === 4
              ? saidOf(
                  `the gates DevHub took off and the links it changed, kept for the main leader, are one-off rows of the ledger, and the person's answers for the leader facts`,
                )
              : saidOf(
                  `the person's answers for the leader are facts, and what was read from older shapes on every load is converted once`,
                ),
        ...converted.said,
      ],
    };
  }
  if (version === 6) {
    // Version 6: the person's rows of the ledger, the past alarms and the
    // escalations become one store of escalations (`migrateTasksV6`).
    // Then each escalation on a task (`migrateTasksV7`).
    const converted = migrateTasksV6(value);
    const v8 = migrateTasksV7(converted.value, now);
    return {
      file: v8.file,
      from: version,
      said: [
        saidOf(
          `the escalations and what else was on the board (a CLI's prompt, what DevHub raised itself, open or closed) are one store of escalations, numbers kept, each on a task`,
        ),
        ...converted.said,
        ...v8.said,
      ],
    };
  }
  if (version === 7) {
    // Version 7: every escalation is on a task — one about no task gets a
    // tracking task of its own (`migrateTasksV7`).
    const converted = migrateTasksV7(value, now);
    return {
      file: converted.file,
      from: version,
      said: [saidOf(`every escalation is on a task`), ...converted.said],
    };
  }
  if (version === 9) {
    // Version 9: each task records its primary member (`migrateTasksV9`).
    const converted = migrateTasksV9(value);
    return {
      file: converted.file,
      from: version,
      said: [
        saidOf(
          `each task records its primary member, and the bug reports are 困りごと (troubles)`,
        ),
        ...converted.said,
      ],
    };
  }
  if (version === 10) {
    // Version 10: the bug report is the 困りごと (`migrateTasksV10`).
    const converted = migrateTasksV10(value);
    return {
      file: converted.file,
      from: version,
      said: [
        saidOf(`the bug reports are 困りごと (troubles)`),
        ...converted.said,
      ],
    };
  }
  if (version === 8) {
    // Version 8: one ladder, bug reports apart (`migrateTasksV8`).
    const converted = migrateTasksV8(value, now);
    return {
      file: converted.file,
      from: version,
      said: [
        saidOf(
          `each row's notices are the rungs told, open DevHub bugs are 困りごと (troubles)`,
        ),
        ...converted.said,
      ],
    };
  }
  // This version, or one this DevHub does not read: refused by the reader.
  const leftOut: string[] = [];
  const file = tasksFromJson(todaysForm(value, leftOut));
  return {
    file,
    ...(leftOut.length === 0 ? {} : { from: Number(version) }),
    said: [...leftOut, ...unparsedRows(value), ...unparsedMemory(value)],
  };
}
