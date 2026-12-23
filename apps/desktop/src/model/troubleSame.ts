/**
 * The duplicate check of an agent's report (`docs/orchestrator.md`,
 * "困りごと", "One report per defect"): before `trouble new`
 * files a report, one `quick_text` step reads it beside the reports open
 * now and says whether it is the same defect as one of them. Same: it is
 * not filed, and its raiser is pointed at that one. Anything else — no
 * usable profile, a failure, no answer in time, an answer that is neither
 * `NONE` nor one open report's number — files it as raised, and DevHub
 * raises its own report on the check (`sameCheckReport`): never swallowed.
 *
 * Pure: the question, the answer as read, the report on a failed check.
 */

import { type TroubleId } from "./orchestrationIds.js";
import { dateTime } from "./clockTime.js";
import { scrubSecrets } from "./secretShapes.js";
import { injected } from "./injectedTexts.js";
import type { Reason } from "./refusal.js";
import type { Trouble } from "./troubles.js";

/** The most open reports the question carries (the newest). */
export const SAME_CANDIDATES = 30;

/** The most of each open report's body the question carries. */
export const SAME_BODY_CHARS = 400;

/** The most of the new report the question carries. */
export const SAME_REPORT_CHARS = 3_000;

/** A report as the check reads it. */
export interface SameCandidate {
  readonly id: TroubleId;
  readonly title: string;
  readonly markdown: string;
}

/** `text` cut to `chars`, marked when cut. */
function cut(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars)}…` : text;
}

/**
 * The open reports the question carries: the newest `SAME_CANDIDATES`,
 * oldest first.
 */
export function sameCandidates<T extends SameCandidate>(
  open: readonly T[],
): readonly T[] {
  return [...open].sort((a, b) => a.id - b.id).slice(-SAME_CANDIDATES);
}

/**
 * The question (`trouble_same`): the new report's title and body (cut to
 * `SAME_REPORT_CHARS`) and each candidate's number, title and the start
 * of its body (`SAME_BODY_CHARS`), the whole question with any secret
 * replaced (`scrubSecrets`).
 */
export function samePrompt(
  report: { readonly title: string; readonly markdown: string },
  candidates: readonly SameCandidate[],
): string {
  const open = candidates
    .map((one) =>
      [
        `## ${String(one.id)}: ${one.title}`,
        cut(one.markdown.trim(), SAME_BODY_CHARS),
      ].join("\n"),
    )
    .join("\n\n");
  return scrubSecrets(
    injected("trouble_same", {
      REPORT: cut(`# ${report.title}\n\n${report.markdown}`, SAME_REPORT_CHARS),
      OPEN: open,
    }),
  );
}

/** What the check's answer says. */
export type SameVerdict =
  | { readonly kind: "new" }
  | { readonly kind: "same"; readonly id: TroubleId };

/**
 * The answer, read strictly: `NONE`, or exactly one candidate's number
 * (`12`, `trouble 12`). Undefined: neither — the check did not answer
 * (the report is filed).
 */
export function sameVerdictOf(
  reply: string,
  candidates: readonly SameCandidate[],
): SameVerdict | undefined {
  const said = reply
    .trim()
    .replace(/[.。]$/u, "")
    .trim();
  if (/^NONE$/iu.test(said)) return { kind: "new" };
  const named = /^(?:trouble\s*)?(\d+)$/iu.exec(said);
  if (named === null) return undefined;
  const id = Number(named[1]);
  const same = candidates.find((one) => one.id === id);
  return same && { kind: "same", id: same.id };
}

/** Why a check gave no verdict. */
export type SameCheckCause = "no_profile" | "unclear" | "failed";

/** A report's short title, by what kept the quick_text prompt from an answer. */
export const QUICK_TEXT_TITLES: Readonly<Record<SameCheckCause, string>> = {
  no_profile: "短い問いのプロファイルがない",
  unclear: "短い問いの答えが読めない",
  failed: "短い問いが失敗した",
};

/**
 * The report DevHub raises when the check gave no verdict and the
 * agent's report was filed unchecked: one stands per cause (its condition), so
 * a cause that fails every time (no profile) raises one; while it is
 * open, the checks failing the same way are logged only.
 */
export function sameCheckReport(
  failure: {
    readonly cause: SameCheckCause;
    readonly reason: Reason;
  },
  report: { readonly id: TroubleId; readonly title: string },
  now: number,
): Pick<Trouble, "title" | "markdown" | "reason" | "condition"> {
  return {
    reason: failure.reason,
    condition: {
      subject: "devhub",
      kind: "trouble_same",
      marks: failure.cause,
    },
    title: `困りごとの重複を確かめられない（${QUICK_TEXT_TITLES[failure.cause]}）`,
    markdown: [
      `DevHub は、困りごと trouble ${String(report.id)}「${report.title}」が開いている困りごとと同じものかを確かめられなかったので、確かめずに上げました。理由: ${failure.reason.shown}`,
      "同じ困りごとが重ねて上がっているかもしれません。",
      `- 時刻: ${dateTime(now)}`,
      "この困りごとが開いている間は、同じ理由で確かめられなかったものは DevHub のログに残すだけで、困りごとを新しく立てません。理由を取り除いたら閉じてください。",
    ].join("\n\n"),
  };
}
