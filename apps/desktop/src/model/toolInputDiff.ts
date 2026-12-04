/**
 * The change a file tool's call asks for, read from its input: Claude's
 * `Edit` (`old_string` → `new_string`), `MultiEdit` (each of its `edits`)
 * and `Write` (the whole `content`, added). One function for the two places
 * that draw it: the call's readable view once the call is made
 * (`claude/adapter.ts`, until the CLI's own patch replaces it) and the
 * permission card that asks whether it may be (`RequestCard.tsx`).
 *
 * An edit is drawn as the lines it changes, with their context
 * (`diffHunks`), not its two strings whole. The diff has no line numbers
 * (each hunk is a bare `@@`): the input says what is replaced, not where. A
 * text's final line end ends its last line, it does not start another
 * (`splitLines`), so `"a\n"` is one line, as a file's is.
 */

import type { FileDiff, JsonValue } from "./conversation.js";
import { diffHunks } from "./lineDiff.js";

type JsonObject = { readonly [key: string]: JsonValue };

/** The tools whose input is a change to a file. */
export const FILE_TOOLS: ReadonlySet<string> = new Set([
  "Edit",
  "MultiEdit",
  "Write",
]);

const text = (value: JsonValue | undefined): string =>
  typeof value === "string" ? value : "";

function replaced(edit: JsonValue): string[][] {
  if (typeof edit !== "object" || edit === null || Array.isArray(edit))
    return [];
  const { old_string: before, new_string: after } = edit as JsonObject;
  return diffHunks(text(before), text(after));
}

/** What `name`'s call with `input` changes, or undefined for any other tool or an input with nothing to draw. */
export function toolInputDiff(
  name: string,
  value: JsonValue,
): FileDiff | undefined {
  if (!FILE_TOOLS.has(name)) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const input = value as JsonObject;
  const path = input.file_path;
  if (typeof path !== "string") return undefined;
  const hunks =
    name === "Write"
      ? diffHunks("", text(input.content))
      : name === "MultiEdit"
        ? (Array.isArray(input.edits) ? input.edits : []).flatMap(replaced)
        : replaced(input);
  const written = hunks.filter((hunk) => hunk.length > 0);
  if (written.length === 0) return undefined;
  return {
    path,
    unifiedDiff: written.map((hunk) => ["@@", ...hunk].join("\n")).join("\n"),
  };
}
