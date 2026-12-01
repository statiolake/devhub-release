import type { ToolEntry, ToolOutput, TranscriptEntry } from "./conversation.js";

/**
 * The one shape of every escalation DevHub raises by a rule (`Escalation.rule`:
 * a DevHub bug, a ladder's end, direct talk, an agent taken back, a deadline,
 * cards GitHub could not be read for, no profile to run on): what went wrong,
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
