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
} from "./conversation.js";

/** What one of the two said, as an excerpt marks whose words they are; none for no words. */
const saidLine = (by: "user" | "assistant", text: string) =>
  text.trim() === "" ? undefined : `[${by}] ${text.trim()}`;

/**
 * The transcript excerpts DevHub adds to what it raises (an escalation of
 * a member's live request, a bug report): the tail of the conversation
 * just before the problem, read once.
 */

/** The most of a transcript an escalation carries: its tail. */
export const TRANSCRIPT_EXCERPT_CHARS = 3000;

/** The most of one message an excerpt keeps (its start). */
export const EXCERPT_LINE_CHARS = 2_000;

/**
 * The transcript just before a problem, as an escalation carries it: the
 * words of the conversation — the person's (`[user]`, an answer to a
 * question included) and the agent's (`[assistant]`, its text blocks; never
 * its thinking) — and none of its tool calls, which are noise to whoever
 * reads it. A failure is kept as one line only where it is the cause: a
 * failed or denied tool call, an error notice or a failed turn with no
 * words of the agent after it (`[tool error]`, `[error]`, `[turn failed]`).
 * A subagent's entries are its own and left out. Undefined: no words at all.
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
  // Only what no word of the agent's follows can be the cause.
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

/** What a failed call said of its failure: its stderr, else its output. */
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

/** What failed around an agent's own acts, on a line: an error it was shown, a turn that failed; undefined: neither. */
function faultLine(one: TranscriptEntry): string | undefined {
  if (one.kind === "notice" && one.level === "error")
    return `[error] ${firstLine(one.text)}`;
  if (one.kind === "turn-end" && one.outcome === "failed")
    return `[turn failed] ${firstLine(one.detail ?? "")}`.trimEnd();
  return undefined;
}

/** The section appended once `who`'s transcript is read: its tail, fenced. */
export function transcriptSection(who: string, text: string): string {
  const tail = endTo(text, TRANSCRIPT_EXCERPT_CHARS);
  return ["", `## 直前の会話 (${who}、抜粋)`, fencedCode(tail, "text")].join(
    "\n",
  );
}

/** The most of one call an account line keeps. */
export const ACCOUNT_CALL_CHARS = 300;

/**
 * What an agent did after the message at `asked`, to the end of its
 * conversation as read (`entries`): the account a report raised when a
 * ladder ran out carries for each agent it told (`lastWordsSection`).
 * Every top-level entry after the message, in order: what it was told
 * since (`[user]` — a leader's instruction to a member is part of what
 * happened), its words (`[assistant]`), each call it made on one line with
 * how it went (`[tool]`: an agent acts through its calls, so words alone
 * do not say what it did), and a failure (`[error]`, `[turn failed]`).
 * Never cut at the next message: the account runs to the moment it is
 * read. Undefined: nothing after the message.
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

/** How many of the latest entries a member's activity excerpt reads. */
export const ACTIVITY_ENTRIES = 30;
/** The most of one tool's command or output an activity line keeps. */
export const ACTIVITY_FIELD_CHARS = 240;

/**
 * What a member is doing, for the check of whether it waits
 * (`OrchestratorService`, `waitWatch.ts`): its latest `ACTIVITY_ENTRIES`
 * entries — its words, and each tool call compactly: the name, the command
 * it runs, foreground or background, its status and how long it has run
 * (`runningFor`, ms; undefined when not known) — and the CLI's own list of
 * background tasks. Long fields are cut. Undefined: nothing to read.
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
      `[tool ${one.tool}] ${cut(calledFor(one))} (${background ? "background" : "foreground"}, ${one.status}${one.status === "running" && ran !== undefined ? `, ${timeLength(ran, { language: "en" })}` : ""})${output === undefined || one.status === "running" ? "" : ` → ${cut(output)}`}`,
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

/** What a call did, in a line: the command it ran, else its title. */
export function calledFor(call: ToolEntry): string {
  return call.target?.as === "command"
    ? call.target.text
    : callTitleText(call.title);
}
