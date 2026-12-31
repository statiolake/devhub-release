/**
 * The tasks file as this DevHub keeps it, from its JSON in whatever form it
 * was written (`readTasksFile`), or from the files before there was one
 * (`convertOldFiles`): the one door the store reads by.
 *
 * What is stored is known in this folder alone: `current/` reads today's
 * form, strictly, and `old/` turns every older one into it, once, as it is
 * read. The domain (`model/`) and the application know today's types and no
 * stored text, no version and no word that is gone.
 */

import type { ToldTasks } from "../tasksFile.js";
import { isRecord } from "../record.js";
import type { ClosedTask } from "../archive.js";
import { tasksFromJson } from "./current/file.js";
import { unparsedRows } from "./current/ledger.js";
import { unparsedMemory } from "./current/memory.js";
import { readOlder, readV12 } from "./old/versions.js";
import { type SetAside, withoutUnnamed } from "./setAside.js";

export { convertOldFiles } from "./old/beforeTasks.js";

/**
 * What reading the tasks file came to (`readTasksFile`). `said`, for the log,
 * says each thing converted or dropped; empty: the file is as the store wrote
 * it, and nothing is written.
 */
export interface TasksFileRead extends ToldTasks {
  readonly ended: readonly ClosedTask[];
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
  /** The store keeps them with the file (`TasksFile.unread`). */
  readonly setAside: readonly SetAside[];
}

/**
 * The tasks file (its JSON, `parsed`), as this DevHub keeps it.
 *
 * What cannot be re-read without GitHub starts empty. A version this DevHub
 * does not read is refused by the reader (`tasksFromJson`), whole.
 */
export function readTasksFile(parsed: unknown, now: number): TasksFileRead {
  if (!isRecord(parsed))
    return { file: tasksFromJson(parsed), ended: [], setAside: [], said: [] };
  const { value, left } = withoutUnnamed(parsed);
  const version = Number(parsed["version"]);
  const read =
    version < 12
      ? readOlder(value, now)
      : version === 12
        ? readV12(value)
        : {
            file: tasksFromJson(value),
            ended: [],
            ...(left.length === 0 ? {} : { from: version }),
            said: [...unparsedRows(value), ...unparsedMemory(value)],
          };
  return {
    ...read,
    setAside: left,
    said: [
      ...left.map(({ why }) => `${why}; it is whole in the copy.`),
      ...read.said,
    ],
  };
}
