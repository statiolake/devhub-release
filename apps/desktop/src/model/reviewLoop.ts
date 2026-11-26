/**
 * The review loop: a task's implementation, paired with a review.
 *
 * A task with a deliverable is worked by a solver (a メンバー started with
 * `--purpose solver`). When the solver says its work is done (`review
 * done`), DevHub starts a reviewer member on the same task (`--purpose
 * review_light`, or `review_deep` when the task leader chose it), with a
 * brief: what was asked, where the work is, what to check. The reviewer
 * answers with a verdict (`review verdict ok|ng --findings -`):
 *
 * - **NG**: the findings go back to the solver, said by the task leader;
 *   the solver fixes and says done again, and the same reviewer (its
 *   session resumed when it stopped) is asked again.
 * - **OK**: the round passed; the task may raise its completion report.
 *
 * After `REVIEW_NG_LIMIT` NG rounds in a row DevHub stops the loop and asks
 * the master (a completion-report kind of question: "the implementation and
 * the review disagree"), with the findings of every round.
 *
 * **The gate.** `escalation new --review` and `task done` on a task with a
 * deliverable are refused until its latest implementation round has an OK
 * (`completionProblem`). A task with no deliverable — no bound solver, only
 * research, chore or quick_text members — is exempt, and the task leader
 * or the master may skip the review with a reason (`review skip`, kept in
 * the decision log).
 *
 * See `docs/orchestrator.md`, "The review loop". Pure: no clock, no I/O.
 */

/** The two depths a review takes: the reviewer's purpose. */
export type ReviewDepth = "review_light" | "review_deep";

export const REVIEW_DEPTHS: readonly ReviewDepth[] = [
  "review_light",
  "review_deep",
];

export const DEFAULT_REVIEW_DEPTH: ReviewDepth = "review_light";

/** NG rounds in a row before DevHub stops looping and asks the master. */
export const REVIEW_NG_LIMIT = 3;

/** Where a task's review loop stands. */
export type ReviewPhase =
  /** The solver works (first round, nothing reported yet). */
  | "implementing"
  /** The solver said done; the reviewer reviews this round. */
  | "reviewing"
  /** The reviewer said NG; the solver fixes. */
  | "rejected"
  /** The reviewer said OK on the latest round. */
  | "approved"
  /** `REVIEW_NG_LIMIT` NGs in a row: the master is asked. */
  | "stuck";

export type ReviewVerdict = "ok" | "ng";

/** One implementation round and the review of it. */
export interface ReviewRound {
  /** 1-based. */
  readonly round: number;
  /** The solver said done, epoch ms. */
  readonly doneAt: number;
  /** Who said it. */
  readonly solverId?: string;
  /** What the solver said of the round. */
  readonly note?: string;
  readonly verdict?: ReviewVerdict;
  readonly findings?: string;
  readonly verdictAt?: number;
}

/** The review loop's record on a task (`Task.review`). */
export interface TaskReview {
  readonly phase: ReviewPhase;
  readonly depth: ReviewDepth;
  /** Why the task leader chose this depth (absent: the default). */
  readonly depthReason?: string;
  /** The reviewer member, once started: resumed for every later round. */
  readonly reviewerId?: string;
  /** Oldest first; the last is the latest round. */
  readonly rounds: readonly ReviewRound[];
  /** Review skipped by the task leader or the master, with why. */
  readonly skipped?: {
    readonly by: string;
    readonly reason: string;
    readonly at: number;
  };
  /** The master's question raised by the loop guard. */
  readonly escalation?: number;
}

/** How many rounds a task keeps on record. */
export const REVIEW_ROUNDS_MAX = 20;
/** The longest note or findings kept for a round. */
export const REVIEW_TEXT_MAX = 8_000;

/** The purposes whose work has no deliverable of its own to review. */
export const NO_DELIVERABLE_PURPOSES: readonly string[] = [
  "research",
  "chore",
  "quick_text",
];

/** A reviewer's purpose: its work is the review, not a deliverable. */
export function isReviewPurpose(purpose: string | undefined): boolean {
  return purpose === "review_light" || purpose === "review_deep";
}

/**
 * Whether the task's members make a deliverable: some bound agent is a
 * solver (`--purpose solver`, the default of a worker started with neither
 * `--purpose` nor `--profile`). One whose purpose is not recorded (started
 * by the person, or before purposes were kept) makes none the loop knows of.
 */
export function hasDeliverable(
  agents: readonly { readonly agentId: string; readonly purpose?: string }[],
  review: TaskReview | undefined,
): boolean {
  if (review !== undefined && review.rounds.length > 0) return true;
  return agents.some(
    (one) => one.purpose === "solver" && one.agentId !== review?.reviewerId,
  );
}

function clip(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  return trimmed.length > REVIEW_TEXT_MAX
    ? `${trimmed.slice(0, REVIEW_TEXT_MAX)}…`
    : trimmed;
}

export class ReviewLoopError extends Error {}

function refuse(message: string): never {
  throw new ReviewLoopError(message);
}

/** A loop not begun: the solver is at work, on the default depth. */
export function freshReview(): TaskReview {
  return { phase: "implementing", depth: DEFAULT_REVIEW_DEPTH, rounds: [] };
}

/** The latest round, when there is one. */
export function latestRound(review: TaskReview): ReviewRound | undefined {
  return review.rounds[review.rounds.length - 1];
}

/** NG verdicts in a row, newest back. */
export function ngStreak(review: TaskReview): number {
  let count = 0;
  for (let at = review.rounds.length - 1; at >= 0; at -= 1) {
    const one = review.rounds[at]!;
    if (one.verdict === "ng") count += 1;
    else if (one.verdict === "ok") break;
  }
  return count;
}

/** NG verdicts in all. */
export function ngCount(review: TaskReview): number {
  return review.rounds.filter((one) => one.verdict === "ng").length;
}

/**
 * The solver said this round is done (`review done`): a new round, waiting
 * for the reviewer. Refused while a round is under review already, and
 * after the loop guard stopped it (the master decides).
 */
export function roundDone(
  review: TaskReview | undefined,
  solverId: string | undefined,
  note: string | undefined,
  now: number,
): TaskReview {
  const base = review ?? freshReview();
  if (base.phase === "reviewing")
    refuse(
      `round ${String(latestRound(base)?.round ?? 0)} is under review already: wait for the reviewer's verdict (it comes to you as a message).`,
    );
  if (base.phase === "stuck")
    refuse(
      `the review loop stopped after ${String(ngStreak(base))} NG rounds and the master is asked${base.escalation === undefined ? "" : ` (esc=${String(base.escalation)})`}: wait for the answer.`,
    );
  const round: ReviewRound = {
    round: (latestRound(base)?.round ?? 0) + 1,
    doneAt: now,
    ...(solverId === undefined ? {} : { solverId }),
    ...(clip(note) === undefined ? {} : { note: clip(note)! }),
  };
  const { skipped: _skipped, ...rest } = base;
  return {
    ...rest,
    phase: "reviewing",
    rounds: [...base.rounds, round].slice(-REVIEW_ROUNDS_MAX),
  };
}

/** The reviewer member DevHub started (or resumed) for the loop. */
export function withReviewer(review: TaskReview, agentId: string): TaskReview {
  return review.reviewerId === agentId
    ? review
    : { ...review, reviewerId: agentId };
}

/** What a verdict leads to. */
export type VerdictOutcome =
  | { readonly kind: "approved"; readonly review: TaskReview }
  | {
      readonly kind: "rejected";
      readonly review: TaskReview;
      readonly ng: number;
    }
  | {
      readonly kind: "stuck";
      readonly review: TaskReview;
      readonly ng: number;
    };

/**
 * The reviewer's verdict on the latest round. NG needs findings. After
 * `limit` NG rounds in a row the loop stops (`stuck`): the master is asked.
 */
export function recordVerdict(
  review: TaskReview | undefined,
  verdict: ReviewVerdict,
  findings: string | undefined,
  now: number,
  limit: number = REVIEW_NG_LIMIT,
): VerdictOutcome {
  if (review === undefined || review.phase !== "reviewing")
    refuse(
      review?.phase === "approved"
        ? "the latest round has its OK already: nothing waits for a verdict."
        : "no round waits for a review: the solver has not said done (review done).",
    );
  const text = clip(findings);
  if (verdict === "ng" && text === undefined)
    refuse(
      "an NG needs its findings (--findings -, on stdin): what is wrong, where, and what would make it OK.",
    );
  const last = latestRound(review)!;
  const judged: ReviewRound = {
    ...last,
    verdict,
    ...(text === undefined ? {} : { findings: text }),
    verdictAt: now,
  };
  const rounds = [...review.rounds.slice(0, -1), judged];
  if (verdict === "ok")
    return {
      kind: "approved",
      review: { ...review, rounds, phase: "approved" },
    };
  const next: TaskReview = { ...review, rounds, phase: "rejected" };
  const ng = ngStreak(next);
  return ng >= limit
    ? { kind: "stuck", review: { ...next, phase: "stuck" }, ng }
    : { kind: "rejected", review: next, ng };
}

/** The task leader chose the review's depth, with why. */
export function withDepth(
  review: TaskReview | undefined,
  depth: ReviewDepth,
  reason: string,
): TaskReview {
  const why = clip(reason);
  if (why === undefined)
    refuse(
      "--reason is required: why this depth (size, irreversible areas, security, migrations…).",
    );
  return { ...(review ?? freshReview()), depth, depthReason: why };
}

/** Review skipped for the task, by the task leader or the master, with why. */
export function withSkip(
  review: TaskReview | undefined,
  by: string,
  reason: string,
  now: number,
): TaskReview {
  const why = clip(reason);
  if (why === undefined)
    refuse(
      "--reason is required: why this task needs no review (it is kept in the decision log).",
    );
  return {
    ...(review ?? freshReview()),
    skipped: { by, reason: why, at: now },
  };
}

/** The loop guard's question to the master, once raised. */
export function withEscalation(review: TaskReview, id: number): TaskReview {
  return { ...review, escalation: id };
}

/**
 * Why the task may not raise its completion report yet; undefined when it
 * may: no deliverable, review skipped, or the latest round has its OK.
 */
export function completionProblem(
  taskId: number,
  agents: readonly { readonly agentId: string; readonly purpose?: string }[],
  review: TaskReview | undefined,
): string | undefined {
  if (review?.skipped !== undefined) return undefined;
  if (!hasDeliverable(agents, review)) return undefined;
  const t = String(taskId);
  const skip = `Only if this task truly needs no review: devhub --tell review skip ${t} --reason "…" (the task leader or the master; it is logged).`;
  const phase = review?.phase ?? "implementing";
  switch (phase) {
    case "approved":
      return undefined;
    case "implementing":
      return `task=${t} has a deliverable and no review yet: the completion report waits for a reviewer's OK on the latest round. The solver says its work is done with devhub --tell review done --task ${t} --note - ; DevHub then starts the reviewer and routes its verdict. ${skip}`;
    case "reviewing":
      return `task=${t}'s round ${String(latestRound(review!)?.round ?? 0)} is under review: the completion report waits for the reviewer's OK (devhub --tell review status ${t}). ${skip}`;
    case "rejected":
      return `task=${t}'s latest round was sent back by the review (NG ${String(ngStreak(review!))}): fix the findings, say done again (review done --task ${t}), and raise the report after the reviewer's OK. ${skip}`;
    case "stuck":
      return `task=${t}'s review loop stopped after ${String(ngStreak(review!))} NG rounds and the master is asked${review!.escalation === undefined ? "" : ` (esc=${String(review!.escalation)})`}: wait for the answer. ${skip}`;
  }
}

/** The board's words for where the loop stands. */
export function reviewStateWords(
  review: TaskReview | undefined,
): string | undefined {
  if (review === undefined) return undefined;
  if (review.skipped !== undefined) return "レビュー省略";
  switch (review.phase) {
    case "implementing":
      return "実装中";
    case "reviewing":
      return "レビュー中";
    case "rejected":
      return `差し戻し ${String(ngCount(review))} 回目`;
    case "approved":
      return "レビュー OK";
    case "stuck":
      return `差し戻し ${String(ngCount(review))} 回目 (マスター判断待ち)`;
  }
}

/** Every round's findings, for the master's question and the reviewer's memory. */
export function findingsHistory(review: TaskReview): string {
  return review.rounds
    .filter((one) => one.verdict !== undefined)
    .map(
      (one) =>
        `### ラウンド ${String(one.round)}: ${one.verdict === "ok" ? "OK" : "NG"}\n${one.note === undefined ? "" : `実装者の報告: ${one.note}\n`}${one.findings ?? "(指摘なし)"}`,
    )
    .join("\n\n");
}

// --- on disk ------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const PHASES: readonly ReviewPhase[] = [
  "implementing",
  "reviewing",
  "rejected",
  "approved",
  "stuck",
];

/** A task's review read back; undefined when it does not read. */
export function reviewFrom(value: unknown): TaskReview | undefined {
  if (!isRecord(value)) return undefined;
  const phase = value["phase"];
  const depth = value["depth"];
  if (!(PHASES as readonly unknown[]).includes(phase)) return undefined;
  const rounds: ReviewRound[] = [];
  for (const one of Array.isArray(value["rounds"])
    ? (value["rounds"] as unknown[])
    : []) {
    if (!isRecord(one)) continue;
    const round = one["round"];
    const doneAt = one["doneAt"];
    if (typeof round !== "number" || typeof doneAt !== "number") continue;
    const verdict = one["verdict"];
    rounds.push({
      round,
      doneAt,
      ...(typeof one["solverId"] === "string"
        ? { solverId: one["solverId"] }
        : {}),
      ...(typeof one["note"] === "string" ? { note: one["note"] } : {}),
      ...(verdict === "ok" || verdict === "ng" ? { verdict } : {}),
      ...(typeof one["findings"] === "string"
        ? { findings: one["findings"] }
        : {}),
      ...(typeof one["verdictAt"] === "number"
        ? { verdictAt: one["verdictAt"] }
        : {}),
    });
  }
  const skipped = value["skipped"];
  return {
    phase: phase as ReviewPhase,
    depth: (REVIEW_DEPTHS as readonly unknown[]).includes(depth)
      ? (depth as ReviewDepth)
      : DEFAULT_REVIEW_DEPTH,
    ...(typeof value["depthReason"] === "string"
      ? { depthReason: value["depthReason"] }
      : {}),
    ...(typeof value["reviewerId"] === "string"
      ? { reviewerId: value["reviewerId"] }
      : {}),
    rounds,
    ...(isRecord(skipped) &&
    typeof skipped["by"] === "string" &&
    typeof skipped["reason"] === "string" &&
    typeof skipped["at"] === "number"
      ? {
          skipped: {
            by: skipped["by"],
            reason: skipped["reason"],
            at: skipped["at"],
          },
        }
      : {}),
    ...(typeof value["escalation"] === "number"
      ? { escalation: value["escalation"] }
      : {}),
  };
}
