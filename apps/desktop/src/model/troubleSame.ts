/**
 * The duplicate check of an agent's report (`docs/orchestrator.md`, "One report
 * per defect").
 */

import { PURPOSE_NAMES, purposeRow } from "./orchestratorPurposes.js";
import { conditionOn } from "./condition.js";
import { troubleTag } from "./raised.js";
import { openingOf, onlyWordOf } from "./replyWord.js";
import { DEVHUB_SUBJECT } from "./subject.js";
import { cutTo } from "./cutText.js";
import type { TroubleId } from "./ids.js";
import { dateTime } from "./clockTime.js";
import { injected } from "./injectedTexts.js";
import type { Reason } from "./refusal.js";
import { troubleBody, type Trouble, type TroubleChanges } from "./troubles.js";

export const SAME_CANDIDATES = 30;

/** Of each open report's body. */
export const SAME_BODY_CHARS = 400;

/** Of the new report. */
export const SAME_REPORT_CHARS = 3_000;

export type SameCandidate = Pick<
  Trouble,
  "id" | "number" | "title" | "markdown" | "reading"
>;

/** The newest `SAME_CANDIDATES`, oldest first. */
export function sameCandidates<T extends SameCandidate>(
  open: readonly T[],
): readonly T[] {
  return [...open].sort((a, b) => a.number - b.number).slice(-SAME_CANDIDATES);
}

export function samePrompt(
  report: Required<TroubleChanges>,
  candidates: readonly SameCandidate[],
): string {
  const open = candidates
    .map((one) =>
      [
        `## ${String(one.number)}: ${one.title}`,
        cutTo(troubleBody(one).trim(), SAME_BODY_CHARS),
      ].join("\n"),
    )
    .join("\n\n");
  return injected("trouble_same", {
    REPORT: cutTo(`# ${report.title}\n\n${report.markdown}`, SAME_REPORT_CHARS),
    OPEN: open,
  });
}

export type SameVerdict =
  | { readonly kind: "new" }
  | { readonly kind: "same"; readonly id: TroubleId };

/**
 * The answer, read strictly: `NONE`, or exactly one candidate's number (`12`,
 * `trouble 12`). Undefined: neither.
 */
export function sameVerdictOf(
  reply: string,
  candidates: readonly SameCandidate[],
): SameVerdict | undefined {
  const opening = openingOf(reply);
  const said =
    opening?.word.toLowerCase() === "trouble"
      ? onlyWordOf(opening.rest)
      : onlyWordOf(reply);
  if (said?.toUpperCase() === "NONE") return { kind: "new" };
  const number = Number(said);
  const same = candidates.find((one) => one.number === number);
  return same && { kind: "same", id: same.id };
}

export const SAME_CHECK_CAUSES = ["no_profile", "unclear", "failed"] as const;
export type SameCheckCause = (typeof SAME_CHECK_CAUSES)[number];

/**
 * Why a leader's last words could not be checked for the master; `not_taken`:
 * read as for the master, but the leader did not take the note about it.
 */
export const WORDS_UNREAD_CAUSES = [...SAME_CHECK_CAUSES, "not_taken"] as const;
export type WordsUnreadCause = (typeof WORDS_UNREAD_CAUSES)[number];

export const QUICK_TEXT_TITLES: Readonly<Record<SameCheckCause, string>> = {
  no_profile: `${purposeRow("quick_text")}がない`,
  unclear: `${PURPOSE_NAMES.quick_text}の答えが読めない`,
  failed: `${PURPOSE_NAMES.quick_text}が失敗した`,
};

export interface SameCheckFailure {
  readonly cause: SameCheckCause;
  readonly reason: Reason;
}

/**
 * For a report of a failed check: one stands per cause, `what` failing the same
 * way is only logged.
 */
export const oneStandsPerCause = (what: string): string =>
  `この困りごとが開いている間は、同じ理由で確かめられなかった${what}は DevHub のログに残すだけで、困りごとを新しく立てません。理由を取り除いたら閉じてください。`;

/**
 * The report DevHub raises when the check gave no verdict, so that the agent's
 * was filed unchecked.
 */
export function sameCheckReport(
  failure: SameCheckFailure,
  report: Pick<Trouble, "number" | "title">,
  now: number,
): Pick<Trouble, "title" | "markdown" | "reason" | "condition"> {
  return {
    reason: failure.reason,
    condition: conditionOn(DEVHUB_SUBJECT, "trouble_same", failure.cause),
    title: `困りごとの重複を確かめられない（${QUICK_TEXT_TITLES[failure.cause]}）`,
    markdown: [
      `DevHub は、困りごと ${troubleTag(report)}が開いている困りごとと同じものかを確かめられなかったので、確かめずに上げました。理由: ${failure.reason.shown}`,
      "同じ困りごとが重ねて上がっているかもしれません。",
      `- 時刻: ${dateTime(now)}`,
      oneStandsPerCause("もの"),
    ].join("\n\n"),
  };
}
