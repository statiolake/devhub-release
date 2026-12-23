/**
 * What a tool call's title says to the person, `Verb: target`, wherever it is
 * read (the call's row, the Sidebar's, the phone's): a target that is the
 * file or folder the call is given is said from the Agent's folder, as its
 * diff and its permission card say it. A command that begins with a path is a
 * command, and is said whole.
 */

import type { ToolEntry } from "./conversation.js";
import { baseName, parentPath, stripSlashes } from "./pathNames.js";
import { pathBelow } from "./pathWithin.js";

/** A path inside the Agent's folder, from it; any other, whole. */
export function shownPath(path: string, cwd: string | undefined): string {
  if (cwd === undefined || cwd === "") return path;
  return pathBelow(path, stripSlashes(cwd)) || path;
}

export interface ToolCallWords {
  /** `Edit`; undefined: a title of no such form, all of it the target. */
  readonly verb: string | undefined;
  readonly target: string;
  /** The path as the call has it, where the target is one. */
  readonly path: string | undefined;
}

export function toolCallWords(
  entry: Pick<ToolEntry, "title" | "target">,
  cwd: string | undefined,
): ToolCallWords {
  const { title } = entry;
  const colon = title.indexOf(": ");
  if (colon <= 0) return { verb: undefined, target: title, path: undefined };
  const verb = title.slice(0, colon);
  const target = title.slice(colon + 2);
  return entry.target?.as === "path" && entry.target.text === target
    ? { verb, target: shownPath(target, cwd), path: target }
    : { verb, target, path: undefined };
}

/**
 * The same as one line, for a narrow place that cuts it at its end (the
 * Sidebar's row): the file's name first, then the folder it is in, in the
 * order the Editor's pickers say them.
 */
export function toolCallLine(
  entry: Pick<ToolEntry, "title" | "target">,
  cwd: string | undefined,
): string {
  const { verb, target, path } = toolCallWords(entry, cwd);
  if (verb === undefined) return target;
  const file = path === undefined ? "" : target;
  const folder = parentPath(file);
  return folder === "" || folder === "/"
    ? `${verb}: ${target}`
    : `${verb}: ${baseName(file)} — ${folder}`;
}
