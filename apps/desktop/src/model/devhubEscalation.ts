import { fencedCode } from "./markdownCode.js";
import { cutTo, lineTo, endTo, firstSaid } from "./cutText.js";
import { timeLength } from "./amounts.js";
import {
  type RunningTask,
  type ToolEntry,
  type ToolOutput,
  type TranscriptEntry,
  saidIn,
  isOwnEntry,
  ranInBackground,
  answerLine,
  callTitleText,
  isRunning,
} from "./conversation.js";

const saidLine = (by: "user" | "assistant", text: string) =>
  text.trim() === "" ? undefined : `[${by}] ${text.trim()}`;

/** The transcript excerpts DevHub adds to what it raises. */

export const TRANSCRIPT_EXCERPT_CHARS = 3000;

export const EXCERPT_LINE_CHARS = 2_000;

/**
 * The words of a conversation just before a problem — the person's, an answer
 * to a question included, and the agent's — without its tool calls, which are
 * noise to whoever reads it. A failure is kept, as one line, only where it is
 * the cause: with no words of the agent after it.
 */
export function transcriptExcerpt(
  entries: readonly TranscriptEntry[],
): string | undefined {
  const main = entries.filter(isOwnEntry);
  const said = (one: TranscriptEntry): string | undefined => {
    switch (one.kind) {
      case "user":
        return saidLine("user", one.text);
      case "answer":
        return saidLine("user", one.answers.map(answerLine).join("\n"));
      case "assistant":
        return saidLine("assistant", saidIn(one));
      default:
        return undefined;
    }
  };
  let lastWords = -1;
  main.forEach((one, at) => {
    if (one.kind === "assistant" && said(one) !== undefined) lastWords = at;
  });
  const cause = (one: TranscriptEntry): string | undefined => {
    switch (one.kind) {
      case "tool":
        return one.status === "failed" || one.status === "denied"
          ? `[tool error] ${firstLine(callTitleText(one.title))}: ${one.status === "denied" ? "denied" : firstLine(toolErrorText(one) ?? "failed")}`
          : undefined;
      default:
        return faultLine(one);
    }
  };
  const lines = main.flatMap((one, at) => {
    const line = said(one) ?? (at > lastWords ? cause(one) : undefined);
    return line === undefined ? [] : [cutTo(line, EXCERPT_LINE_CHARS)];
  });
  return lines.length === 0 ? undefined : lines.join("\n");
}

function firstLine(text: string): string {
  return cutTo(firstSaid(text), 300);
}

function toolErrorText(one: ToolEntry): string | undefined {
  const parts: ToolOutput = one.output ?? [];
  for (const part of parts) {
    if (part.kind === "command") {
      const text = (part.stderr ?? "").trim() || part.output.trim();
      if (text !== "") return text;
    }
    if (part.kind === "text" && part.text.trim() !== "") return part.text;
  }
  return undefined;
}

function faultLine(one: TranscriptEntry): string | undefined {
  if (one.kind === "notice" && one.level === "error")
    return `[error] ${firstLine(one.text)}`;
  if (one.kind === "turn-end" && one.outcome === "failed")
    return `[turn failed] ${firstLine(one.detail ?? "")}`.trimEnd();
  return undefined;
}

export function transcriptSection(who: string, text: string): string {
  const tail = endTo(text, TRANSCRIPT_EXCERPT_CHARS);
  return ["", `## 直前の会話 (${who}、抜粋)`, fencedCode(tail, "text")].join(
    "\n",
  );
}

export const ACCOUNT_CALL_CHARS = 300;

/**
 * What an agent did after the message at `asked`: the account a report raised
 * when a ladder ran out carries for each agent it told. A leader's instruction
 * to a member is part of what happened, and an agent acts through its calls, so
 * words alone do not say what it did. Never cut at the next message: the
 * account runs to the moment it is read.
 */
export function accountAfter(
  entries: readonly TranscriptEntry[],
  asked: number,
): string | undefined {
  const lines = entries.slice(asked + 1).flatMap((one): string[] => {
    if (!isOwnEntry(one)) return [];
    switch (one.kind) {
      case "user":
        return [saidLine("user", one.text) ?? []].flat();
      case "command":
        return [saidLine("user", one.line ?? "") ?? []].flat();
      case "assistant":
        return [saidLine("assistant", saidIn(one)) ?? []].flat();
      case "tool": {
        const failure =
          one.status === "failed" ? firstLine(toolErrorText(one) ?? "") : "";
        return [
          `[tool] ${lineTo(calledFor(one), ACCOUNT_CALL_CHARS)} (${one.status}${failure === "" ? "" : `: ${failure}`})`,
        ];
      }
      default: {
        const line = faultLine(one);
        return line === undefined ? [] : [line];
      }
    }
  });
  return lines.length === 0
    ? undefined
    : lines.map((line) => cutTo(line, EXCERPT_LINE_CHARS)).join("\n");
}

export const ACTIVITY_ENTRIES = 30;
export const ACTIVITY_FIELD_CHARS = 240;

/**
 * What a member is doing, for the check of whether it waits (`waitWatch.ts`).
 * `runningFor`: in ms; undefined when not known.
 */
export function activityExcerpt(
  entries: readonly TranscriptEntry[],
  backgroundTasks: readonly RunningTask[],
  now: number,
  runningFor: (entry: ToolEntry) => number | undefined,
): string | undefined {
  const cut = (text: string): string => lineTo(text, ACTIVITY_FIELD_CHARS);
  const main = entries.filter(isOwnEntry).slice(-ACTIVITY_ENTRIES);
  const lines = main.flatMap((one): string[] => {
    if (one.kind === "assistant")
      return [saidLine("assistant", cut(saidIn(one))) ?? []].flat();
    if (one.kind === "user")
      return [saidLine("user", cut(one.text)) ?? []].flat();
    if (one.kind !== "tool") return [];
    const background = ranInBackground(one);
    const ran = runningFor(one);
    const output = (one.output ?? []).flatMap((part) =>
      part.kind === "command"
        ? [part.output]
        : part.kind === "text"
          ? [part.text]
          : [],
    )[0];
    return [
      `[tool ${one.tool}] ${cut(calledFor(one))} (${background ? "background" : "foreground"}, ${one.status}${isRunning(one) && ran !== undefined ? `, ${timeLength(ran, { language: "en" })}` : ""})${output === undefined || isRunning(one) ? "" : ` → ${cut(output)}`}`,
    ];
  });
  const tasks = backgroundTasks.map(
    (task) =>
      `- ${task.kind}: ${cut(task.title)}${task.ended === true ? " (ended, the agent not told of it yet)" : task.startedAt === undefined ? "" : ` (${timeLength(now - task.startedAt, { language: "en" })})`}`,
  );
  if (lines.length === 0 && tasks.length === 0) return undefined;
  return [
    ...lines,
    ...(tasks.length === 0
      ? ["[background tasks] none"]
      : ["[background tasks]", ...tasks]),
  ].join("\n");
}

export function calledFor(call: ToolEntry): string {
  return call.target?.as === "command"
    ? call.target.text
    : callTitleText(call.title);
}
