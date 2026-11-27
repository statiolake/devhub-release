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
