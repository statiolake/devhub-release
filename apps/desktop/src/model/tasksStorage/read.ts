/**
 * The tasks file as this DevHub keeps it, from its JSON in whatever form it
 * was written (`readTasksFile`), or from the files before there was one
 * (`convertOldFiles`): the one door the store reads by.
 *
 * What is stored is known in this folder alone: `current/` reads today's
 * form, strictly, and `old/` turns every older one into it, once, as it is
 * read. The domain (`model/`) and the application know today's types and no
 * stored text, no version and no word that is gone.
 *
 * Pure.
 */

import { isRecord } from "../escalationChecks.js";
import { applyPrecedence } from "../forMaster.js";
import type { TasksFile } from "../tasksFile.js";
import { tasksFromJson } from "./current/file.js";
import {
  retireStopEscalations,
  screenLeaderDrafts,
  unscreenApprovals,
  withLeftoversTold,
  withoutLeftovers,
} from "./old/leftovers.js";
import { archivedWith } from "./old/archive.js";
import { convertedToCurrent } from "./old/versions.js";
import { withoutUnnumbered } from "./unnumbered.js";

/** The files of the design before tasks: read where there is no tasks file. */
export { convertOldFiles } from "./old/beforeTasks.js";

/** What reading the tasks file came to (`readTasksFile`). */
export interface TasksFileRead {
  readonly file: TasksFile;
  /**
   * The version the file as read is copied aside under before the converted
   * one is written: a version conversion ran, or something was dropped from a
   * file of this version. Undefined: no copy is owed.
   */
  readonly from?: number;
  /**
   * What the archive beside it (`model/archive.ts`) is turned into with it.
   * Undefined: it is in today's form.
   */
  readonly archived?: (text: string) => string;
  /** The records whose number is none, left out of `file`, each as the person is told it (`withoutUnnumbered`). */
  readonly setAside?: readonly string[];
  /**
   * A line for the log per thing converted or dropped. Empty: the file is
   * as the store wrote it, and nothing is written.
   */
  readonly said: readonly string[];
}

/**
 * The tasks file (its JSON, `parsed`), as this DevHub keeps it.
 * The one entry point: the store reads what this returns and knows no
 * version but its own.
 *
 * First the records whose number is none, set aside each by itself
 * (`withoutUnnumbered`): they are whole in the copy of the file, which the store names.
 * Then what only a conversion or an older build wrote, whatever the
 * file's version (`withoutLeftovers`): re-read once, each thing said.
 * Last the file's version converted to the current one
 * (`convertedToCurrent`), each step on what the one before made.
 *
 * What cannot be re-read without GitHub starts empty, and each thing
 * dropped is a line of `said` of its own. A version this DevHub does not
 * read is refused by the reader (`tasksFromJson`), whole.
 */
export function readTasksFile(parsed: unknown, now: number): TasksFileRead {
  if (!isRecord(parsed)) return { file: tasksFromJson(parsed), said: [] };
  const numbered = withoutUnnumbered(parsed);
  const leftovers = withoutLeftovers(numbered.value);
  const stops = retireStopEscalations(leftovers.value, now);
  const read = convertedToCurrent(stops.value, now);
  // A step's approval held for screening, stored before it went straight
  // to the master (`screenedKind`): on the board, as one raised now is.
  const unscreened = unscreenApprovals(read.file);
  // The leader's own drafts (an outside caller's among them), stored
  // before every agent's escalation was screened on its way up
  // (`screenedKind`): held for screening
  // when shown, as one raised now is.
  const leaders = screenLeaderDrafts(unscreened.file);
  const converted = {
    ...read,
    file: leaders.file,
    said: [...read.said, ...stops.said, ...unscreened.said, ...leaders.said],
  };
  // A task holding two things standing (an escalation and a trouble,
  // or two escalations: stored before the rule of one,
  // `model/forMaster.ts`): the precedence applied, said once.
  const precedence = applyPrecedence(converted.file, now);
  const file = withLeftoversTold(precedence.file, leftovers.told, now);
  // Something dropped or changed in a file of this version: the file as
  // read is copied aside first, as a version conversion's is.
  const from =
    converted.from ??
    (numbered.left.length > 0 ||
    leftovers.told.said.length > 0 ||
    unscreened.said.length > 0 ||
    precedence.said.length > 0
      ? Number(leftovers.value["version"])
      : undefined);
  const said = [
    ...numbered.left.map(({ why }) => `${why}; it is whole in the copy.`),
    ...leftovers.told.said,
    ...converted.said,
    ...precedence.said,
  ];
  const archived = archivedWith(parsed["version"]);
  return {
    file,
    ...(from === undefined ? {} : { from }),
    ...(archived === undefined ? {} : { archived }),
    ...(numbered.left.length === 0
      ? {}
      : { setAside: numbered.left.map(({ shown }) => shown) }),
    said,
  };
}
