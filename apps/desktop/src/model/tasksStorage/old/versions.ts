/** The tasks file's older versions: which conversion each takes, and what is said of it. */

import { TASKS_FILE_VERSION, tasksFromJson } from "../current/file.js";
import type { TasksFileRead } from "../read.js";
import { applyPrecedence } from "../../forMaster.js";
import { withTasksClosed } from "../../tasksSettled.js";
import { withoutEnded } from "./ended.js";
import {
  retireStopEscalations,
  screenLeaderDrafts,
  unscreenApprovals,
  withLeftoversTold,
  withoutLeftovers,
} from "./leftovers.js";
import { type IdOf, idsByNumber } from "./byIds.js";
import { archiveV11, migrateTasksV11 } from "./version11.js";
import { archiveV12, migrateTasksV12 } from "./version12.js";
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

const saidOf = (what: string): string =>
  `the tasks file was converted to version ${String(TASKS_FILE_VERSION)}: ${what}; the old file is copied aside before the converted one is written.`;

function convertedToCurrent(
  value: Record<string, unknown>,
  now: number,
  idOf: IdOf,
): Omit<TasksFileRead, "setAside" | "ended"> {
  const version = value["version"];
  if (version === 1) {
    const converted = migrateTasksV1(value, now, idOf);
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
    const v5 =
      version === 2
        ? migrateTasksV4(migrateTasksV3(migrateTasksV2(value)), now)
        : version === 3
          ? migrateTasksV4(migrateTasksV3(value), now)
          : version === 4
            ? migrateTasksV4(value, now)
            : value;
    const converted = migrateTasksV5(v5, now, idOf);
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
    const converted = migrateTasksV6(value, idOf);
    const v8 = migrateTasksV7(converted.value, now, idOf);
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
    const converted = migrateTasksV7(value, now, idOf);
    return {
      file: converted.file,
      from: version,
      said: [saidOf(`every escalation is on a task`), ...converted.said],
    };
  }
  if (version === 9) {
    const converted = migrateTasksV9(value, idOf);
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
    const converted = migrateTasksV10(value, idOf);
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
    const converted = migrateTasksV8(value, now, idOf);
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
  if (version === 11) {
    const converted = migrateTasksV11(value, idOf);
    return {
      file: converted.file,
      from: version,
      said: [
        saidOf(
          `each task, escalation, trouble and gate has an id of its own beside its number`,
        ),
        ...converted.said,
      ],
    };
  }
  // One this DevHub does not read: refused by the reader.
  return { file: tasksFromJson(value), said: [] };
}

/** Of version 13: its records were kept as today's are, but for who did what to a report. */
export function readV12(
  value: Readonly<Record<string, unknown>>,
): Omit<TasksFileRead, "setAside"> {
  const converted = migrateTasksV12(value);
  return {
    file: converted.file,
    from: 12,
    ended: [],
    archived: archiveV12,
    said: [
      saidOf(
        `who released, moved or revised a report is told by its kind, and a mute names a card only where it is of one`,
      ),
      ...converted.said,
    ],
  };
}

/** A tasks file of a version before 12, each step working on what the one before made. */
export function readOlder(
  parsed: Readonly<Record<string, unknown>>,
  now: number,
): Omit<TasksFileRead, "setAside"> {
  const idOf = idsByNumber();
  const { value, ended, said: endings } = withoutEnded(parsed, now, idOf);
  const leftovers = withoutLeftovers(value);
  const stops = retireStopEscalations(leftovers.value, now);
  const read = convertedToCurrent(stops.value, now, idOf);
  const unscreened = unscreenApprovals(read.file);
  const leaders = screenLeaderDrafts(unscreened.file);
  // What stood open on a closed task is settled as its close would have.
  const settled = withTasksClosed(
    leaders.file,
    new Set(ended.map((one) => one.id)),
    now,
  );
  // A task of a file from before the rule of one may hold two things standing.
  const precedence = applyPrecedence(settled, now);
  return {
    ...read,
    file: withLeftoversTold(precedence.file, leftovers.told, now),
    ended,
    archived: (text) => archiveV11(text, idOf),
    said: [
      ...leftovers.told.said,
      ...endings,
      ...read.said,
      ...stops.said,
      ...unscreened.said,
      ...leaders.said,
      ...precedence.said,
    ],
  };
}
