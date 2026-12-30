import { timeOfDay } from "../../model/clockTime.js";
import {
  type ArgumentKind,
  memberNamed,
} from "../../model/extensions/apiMembers.js";
import type { JsonValue } from "../../model/jsonValue.js";
import type { Redactions } from "../../model/redactions.js";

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

export function summarizeArguments(
  member: string,
  args: readonly JsonValue[],
): string {
  const kinds = memberNamed(member)?.takes ?? [];
  return args
    .map((value, index) => summarize(kinds[index] ?? "size", value))
    .join(", ");
}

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
   * A call, from now on: the answer writes its line, with how it ended and how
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
