import type {
  RunningTask,
  ToolEntry,
  ToolOutput,
  TranscriptEntry,
} from "./conversation.js";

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

/** The most of one call an account line keeps. */
export const ACCOUNT_CALL_CHARS = 300;

/**
 * What an agent did after the message at `asked`, to the end of its
 * conversation as read (`entries`): the account a report raised when a
 * ladder ran out carries for each agent it told (`lastWordsSection`,
 * statiolake/devhub#253). Every top-level entry after the message, in
 * order: what it was told since (`[user]` — a leader's instruction to a
 * member is part of what happened), its words (`[assistant]`), each call
 * it made on one line with how it went (`[tool]`: an agent acts through
 * its calls, so words alone do not say what it did), and a failure
 * (`[error]`, `[turn failed]`). Never cut at the next message: the account
 * runs to the moment it is read. Undefined: nothing after the message.
 */
export function accountAfter(
  entries: readonly TranscriptEntry[],
  asked: number,
): string | undefined {
  const lines = entries.slice(asked + 1).flatMap((one): string[] => {
    if ("parent" in one && one.parent !== null) return [];
    switch (one.kind) {
      case "user":
        return one.text.trim() === "" ? [] : [`[user] ${one.text.trim()}`];
      case "command":
        return one.line === undefined ? [] : [`[user] ${one.line.trim()}`];
      case "assistant": {
        const text = one.blocks
          .flatMap((block) =>
            block.kind === "text" ? [block.markdown.trim()] : [],
          )
          .filter((each) => each !== "")
          .join("\n");
        return text === "" ? [] : [`[assistant] ${text}`];
      }
      case "tool": {
        const input = isJsonObject(one.input) ? one.input : {};
        const call = (
          typeof input["command"] === "string" ? input["command"] : one.title
        )
          .trim()
          .replace(/\s+/gu, " ");
        const failure =
          one.status === "failed"
            ? `: ${firstLine(toolErrorText(one) ?? "")}`.replace(/: $/u, "")
            : "";
        return [
          `[tool] ${call.length > ACCOUNT_CALL_CHARS ? `${call.slice(0, ACCOUNT_CALL_CHARS)}…` : call} (${one.status}${failure})`,
        ];
      }
      case "notice":
        return one.level === "error" ? [`[error] ${firstLine(one.text)}`] : [];
      case "turn-end":
        return one.outcome === "failed"
          ? [`[turn failed] ${firstLine(one.detail ?? "")}`.trimEnd()]
          : [];
      default:
        return [];
    }
  });
  return lines.length === 0
    ? undefined
    : lines.map((line) => line.slice(0, EXCERPT_LINE_CHARS)).join("\n");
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
