/**
 * The call log (`docs/extensions.md`, "The call log"): per extension,
 * in memory, the last `CALL_LOG_BYTES` of lines, shown by the command line's "Show Log of …" row.
 *
 * - **Arguments are summarized, never copied.** A member's arguments are
 *   logged by what each one is (`API_MEMBERS`' `takes`): a file path, an id, a
 *   URL's origin, a program's name, text the person sees anyway. Anything
 *   else is logged as its type and size
 *   alone: buffer text, clipboard contents, edits and bodies never appear.
 * - **Secrets never.** Every value DevHub handed out (`Redactions`, which
 *   the secrets add to) is replaced by exact match in every line, the
 *   part's own `log.*` lines included.
 * - It is never written to disk.
 */

import { timeOfDay } from "../../model/clockTime.js";
import {
  type ArgumentKind,
  memberNamed,
} from "../../model/extensions/apiMembers.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { Redactions } from "../../model/redactions.js";

/** What the log keeps of one extension: its last lines, to this much. */
export const CALL_LOG_BYTES = 2 * 1024 * 1024;

function size(value: JsonValue): string {
  if (value === null) return "null";
  if (typeof value === "string") return `<text, ${String(value.length)} chars>`;
  if (typeof value === "number" || typeof value === "boolean") {
    return `<${typeof value}>`;
  }
  if (Array.isArray(value)) return `<${String(value.length)} items>`;
  return `<object, ${String(Object.keys(value).length)} keys>`;
}

function summarize(kind: ArgumentKind, value: JsonValue): string {
  switch (kind) {
    case "workspace":
    case "served":
    case "agent":
    case "name":
    case "shown":
      return typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
        ? JSON.stringify(value)
        : size(value);
    case "origin":
      if (typeof value !== "string") return size(value);
      try {
        return new URL(value).origin;
      } catch {
        return "<not a URL>";
      }
    case "program":
      return Array.isArray(value) && typeof value[0] === "string"
        ? `${JSON.stringify(value[0])} +${String(value.length - 1)} args`
        : size(value);
    case "edits":
    case "decorations":
    case "diagnostics":
    case "size":
      return size(value);
  }
}

/** A member's arguments as the log shows them. */
export function summarizeArguments(
  member: string,
  args: readonly JsonValue[],
): string {
  const kinds = memberNamed(member)?.takes ?? [];
  return args
    .map((value, index) => summarize(kinds[index] ?? "size", value))
    .join(", ");
}

/** One extension's log: its last `CALL_LOG_BYTES` of lines. */
export class CallLog {
  readonly #redactions: Redactions;
  readonly #limit: number;
  readonly #lines: string[] = [];
  #bytes = 0;

  constructor(redactions: Redactions, limit = CALL_LOG_BYTES) {
    this.#redactions = redactions;
    this.#limit = limit;
  }

  /**
   * A call, from now on: what says how it ended writes its line, with how
   * long it took. `of` is what a call that names another says before its
   * arguments, which are of no member then.
   */
  call(
    now: () => number,
    caller: string,
    capability: string,
    {
      member,
      of,
      args,
    }: {
      readonly member: string;
      readonly of?: string;
      readonly args: readonly JsonValue[];
    },
  ): (outcome: string) => void {
    const started = now();
    return (outcome) => {
      const said =
        of === undefined
          ? summarizeArguments(member, args)
          : `${of}, ${summarizeArguments("", args)}`;
      this.add(
        `${caller} ${capability} ${member}(${said}) ${outcome} ${String(Math.round(now() - started))} ms`,
      );
    };
  }

  /** A line, at the time it is now. */
  add(line: string): void {
    const kept = this.#redactions.masked(
      `${timeOfDay(Date.now(), "milliseconds")} ${line}`,
    );
    this.#lines.push(kept);
    this.#bytes += kept.length * 2;
    while (this.#bytes > this.#limit && this.#lines.length > 1) {
      this.#bytes -= (this.#lines.shift() ?? "").length * 2;
    }
  }

  lines(): readonly string[] {
    // Applied again: a value handed out after a line was written.
    return this.#lines.map((line) => this.#redactions.masked(line));
  }
}
