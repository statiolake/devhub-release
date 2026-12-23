/** The archive's text (`model/archive.ts`) in an older form, turned into today's. */

import { isRecord } from "../../escalationChecks.js";

/**
 * How the archive kept beside a tasks file of `version` is turned into
 * today's form, once, with that file: before version 11 a closed 困りごと was
 * a line of kind `bug`. Undefined: it is in today's form.
 */
export function archivedWith(
  version: unknown,
): ((text: string) => string) | undefined {
  return typeof version === "number" && version <= 10
    ? troublesNamed
    : undefined;
}

/** `text` with each line of kind `bug` of kind `trouble`, the rest as it is. */
function troublesNamed(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (line.trim() === "") return line;
      try {
        const one: unknown = JSON.parse(line);
        return isRecord(one) && one["kind"] === "bug"
          ? JSON.stringify({ ...one, kind: "trouble" })
          : line;
      } catch {
        return line;
      }
    })
    .join("\n");
}
