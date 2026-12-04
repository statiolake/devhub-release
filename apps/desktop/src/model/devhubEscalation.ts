import type {
  RunningTask,
  ToolEntry,
  ToolOutput,
  TranscriptEntry,
} from "./conversation.js";

/**
 * The one shape of every escalation DevHub raises of its own kinds
 * (`Escalation.kind`: a DevHub bug, `stalled`, the end of direct talk, an
 * agent taken back, a deadline, cards GitHub could not be read for, no
 * profile to run on): what went wrong,
 * the transcript just before it (an excerpt, once read), and what 「リトライ」
 * — the default option — runs again. One builder, so they all read alike.
 */

/** The default option of a rule's escalation: run again what failed. */
export const RETRY_OPTION = "リトライ";

/**
 * The default option of a 「DevHub への要望:」: the person upgraded DevHub,
 * and whoever raised it re-reads its documents and skills.
 */
export const REQUEST_UPDATED = "DevHub を更新したので読み直してほしい";

/** The most of a transcript an escalation carries: its tail. */
export const TRANSCRIPT_EXCERPT_CHARS = 3000;

export interface RuleBrief {
  /** What went wrong, line by line: the problem and its evidence. */
  readonly problem: readonly string[];
  /** What 「リトライ」 runs again; absent: the escalation offers other options. */
  readonly retry?: string;
}

/** The markdown of a rule's escalation (`RuleBrief`), before any transcript. */
export function ruleEscalationMarkdown(brief: RuleBrief): string {
  return [
    "## 問題",
    ...brief.problem,
    ...(brief.retry === undefined
      ? []
      : ["", `## ${RETRY_OPTION} (推奨)`, brief.retry]),
  ].join("\n");
}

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
  const main = entries.filter(
    (one) => !("parent" in one) || one.parent === null,
  );
  const said = (one: TranscriptEntry): string | undefined => {
    switch (one.kind) {
      case "user":
        return one.text.trim() === "" ? undefined : `[user] ${one.text.trim()}`;
      case "answer": {
        const words = one.answers
          .map((each) =>
            each.secret
              ? `${each.question} → (秘密)`
              : `${each.question} → ${[...each.chosen, ...(each.written === undefined ? [] : [each.written])].join(" / ")}`,
          )
          .join("\n");
        return words === "" ? undefined : `[user] ${words}`;
      }
      case "assistant": {
        const text = one.blocks
          .flatMap((block) =>
            block.kind === "text" ? [block.markdown.trim()] : [],
          )
          .filter((each) => each !== "")
          .join("\n");
        return text === "" ? undefined : `[assistant] ${text}`;
      }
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
          ? `[tool error] ${firstLine(one.title)}: ${one.status === "denied" ? "denied" : firstLine(toolErrorText(one) ?? "failed")}`
          : undefined;
      case "notice":
        return one.level === "error"
          ? `[error] ${firstLine(one.text)}`
          : undefined;
      case "turn-end":
        return one.outcome === "failed"
          ? `[turn failed] ${firstLine(one.detail ?? "")}`.trimEnd()
          : undefined;
      default:
        return undefined;
    }
  };
  const lines = main.flatMap((one, at) => {
    const line = said(one) ?? (at > lastWords ? cause(one) : undefined);
    return line === undefined ? [] : [line.slice(0, EXCERPT_LINE_CHARS)];
  });
  return lines.length === 0 ? undefined : lines.join("\n");
}

function firstLine(text: string): string {
  return (text.trim().split("\n")[0] ?? "").slice(0, 300);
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

/** The section appended once `who`'s transcript is read: its tail, fenced. */
export function transcriptSection(who: string, text: string): string {
  const tail =
    text.length > TRANSCRIPT_EXCERPT_CHARS
      ? `…${text.slice(-TRANSCRIPT_EXCERPT_CHARS)}`
      : text;
  return [
    "",
    `## 直前のトランスクリプト (${who}、抜粋)`,
    "```text",
    tail.replace(/```/gu, "ʼʼʼ"),
    "```",
  ].join("\n");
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
  const cut = (text: string): string => {
    const line = text.trim().replace(/\s+/gu, " ");
    return line.length > ACTIVITY_FIELD_CHARS
      ? `${line.slice(0, ACTIVITY_FIELD_CHARS)}…`
      : line;
  };
  const minutes = (ms: number): string =>
    ms < 60_000
      ? `${String(Math.round(ms / 1000))}s`
      : `${String(Math.round(ms / 60_000))}min`;
  const main = entries
    .filter((one) => !("parent" in one) || one.parent === null)
    .slice(-ACTIVITY_ENTRIES);
  const lines = main.flatMap((one): string[] => {
    if (one.kind === "assistant") {
      const text = one.blocks
        .flatMap((block) =>
          block.kind === "text" ? [block.markdown.trim()] : [],
        )
        .filter((each) => each !== "")
        .join(" ");
      return text === "" ? [] : [`[assistant] ${cut(text)}`];
    }
    if (one.kind === "user") return [`[user] ${cut(one.text)}`];
    if (one.kind !== "tool") return [];
    const input = isJsonObject(one.input) ? one.input : {};
    const command =
      typeof input["command"] === "string" ? input["command"] : one.title;
    const background =
      one.background !== undefined || input["run_in_background"] === true;
    const ran = runningFor(one);
    const output = (one.output ?? []).flatMap((part) =>
      part.kind === "command"
        ? [part.output]
        : part.kind === "text"
          ? [part.text]
          : [],
    )[0];
    return [
      `[tool ${one.tool}] ${cut(command)} (${background ? "background" : "foreground"}, ${one.status}${one.status === "running" && ran !== undefined ? `, ${minutes(ran)}` : ""})${output === undefined || one.status === "running" ? "" : ` → ${cut(output)}`}`,
    ];
  });
  const tasks = backgroundTasks.map(
    (task) =>
      `- ${task.kind}: ${cut(task.title)}${task.startedAt === undefined ? "" : ` (${minutes(now - task.startedAt)})`}`,
  );
  if (lines.length === 0 && tasks.length === 0) return undefined;
  return [
    ...lines,
    ...(tasks.length === 0
      ? ["[background tasks] none"]
      : ["[background tasks]", ...tasks]),
  ].join("\n");
}

function isJsonObject(
  value: unknown,
): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
