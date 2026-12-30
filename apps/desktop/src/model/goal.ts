/**
 * An Agent's goal (`docs/agent-gui.md`, "A goal"): the one reading of a `/goal`
 * line, for the composer and `devhub --tell agent goal` alike, and the one
 * wording of a goal's status.
 */

import { ok, refused, type Result } from "./result.js";
import { isOneOf } from "./oneOf.js";
import { slashArgs, type SlashRead } from "./slashLine.js";
import { timeLength, tokenCount, tokenWords } from "./amounts.js";
import { clockTime } from "./clockTime.js";

const BUDGET_FLAG = "--budget";
const WITHOUT_BUDGET = `${BUDGET_FLAG} を外して送り直してください。`;

/**
 * A goal's status, one vocabulary for all: Codex's `ThreadGoalStatus`, and
 * the keeper's own four. `checking`: active, its last turn being judged.
 * `check-waiting`: that judgement could not be had, and is asked for again by
 * itself (`AgentGoal.retryAt`). `check-failed`: nor could it then.
 * `check-limited`: as many checks as it may take found it unmet.
 */
export type GoalStatus =
  | "active"
  | "checking"
  | "paused"
  | "blocked"
  | "usage-limited"
  | "budget-limited"
  | "check-waiting"
  | "check-failed"
  | "check-limited"
  | "complete";

export interface AgentGoal {
  /** Codex's objective, Claude's condition: the person's own words. */
  readonly objective: string;
  /** Claude's goal is `active` while it is set: it reports no other status. */
  readonly status: GoalStatus;
  readonly tokensUsed: number | undefined;
  readonly tokenBudget: number | undefined;
  /** Codex alone tells it. */
  readonly timeUsedSeconds: number | undefined;
  /** How many checks found it unmet (Claude's `iterations`, DevHub's). */
  readonly checks: number | undefined;
  /**
   * Why it stands as it does: the last check's words (Claude, DevHub), or
   * what stopped DevHub's.
   */
  readonly lastReason: string | undefined;
  /** When a check that failed is asked for again (epoch ms): `check-waiting` alone. */
  readonly retryAt?: number;
}

/**
 * Whose the Agent's goal is, and what the person can ask of it beyond
 * setting and clearing it. Absent (`SessionFacts.goals`) for a Claude Code
 * that lists no `/goal`.
 */
export interface GoalControls {
  /** `cli`: asked of the CLI. `devhub`: DevHub's keeper's; the CLI has none. */
  readonly by: "cli" | "devhub";
  /** Pause and resume: Codex's and DevHub's. */
  readonly pause: boolean;
  /** A token budget: Codex, and DevHub's where the CLI reports what a turn spent. */
  readonly budget: boolean;
}

export type GoalRequest =
  /** A budget only where `GoalControls.budget`. */
  | ({ readonly kind: "set" } & Pick<AgentGoal, "objective" | "tokenBudget">)
  | { readonly kind: GoalPause }
  | { readonly kind: "clear" };

/** What is asked of a goal only where `GoalControls.pause`. */
export const GOAL_PAUSES = ["pause", "resume"] as const;
export type GoalPause = (typeof GOAL_PAUSES)[number];

export const GOAL_COMMAND = "goal";

export const GOAL_USAGE = "/goal <目標> で目標を決め、/goal clear で外します。";

export function goalHint(controls: GoalControls): string {
  return [
    `${controls.budget ? `[${BUDGET_FLAG} <トークン数>] ` : ""}<目標>`,
    ...(controls.pause ? GOAL_PAUSES : []),
    "clear",
  ].join(" | ");
}

/**
 * Reads the words after `/goal`. `refused` says why a line asks for nothing
 * this CLI's goal does, in the person's terms.
 */
export function goalRequestOf(
  args: string,
  controls: GoalControls,
): SlashRead<GoalRequest> {
  const words = args.trim();
  const word = words.toLowerCase();
  if (word === "") return refused(`目標を書いてください。${GOAL_USAGE}`);
  if (word === "clear") return ok({ kind: "clear" });
  if (isOneOf(GOAL_PAUSES, word)) return checked({ kind: word }, controls);
  const budget = new RegExp(`^${BUDGET_FLAG}(?:=|\\s+)(\\S+)\\s*`, "u").exec(
    words,
  );
  if (budget === null) {
    if (words.startsWith(BUDGET_FLAG))
      return refused(
        `${BUDGET_FLAG} にはトークン数を続けてください (例: /goal ${BUDGET_FLAG} 200000 <目標>)。`,
      );
    return ok({ kind: "set", objective: words, tokenBudget: undefined });
  }
  const tokens = budget[1]!;
  if (!/^[1-9][0-9]*$/u.test(tokens) || !Number.isSafeInteger(Number(tokens)))
    return refused(
      `${BUDGET_FLAG} のトークン数は 1 以上の整数にしてください (${JSON.stringify(tokens)} は読めません)。`,
    );
  const objective = words.slice(budget[0].length).trim();
  if (objective === "")
    return refused(`上限のあとに目標を書いてください。${GOAL_USAGE}`);
  return checked(
    { kind: "set", objective, tokenBudget: Number(tokens) },
    controls,
  );
}

function checked(
  request: GoalRequest,
  controls: GoalControls,
): Result<GoalRequest> {
  const refusal = goalRefused(request, controls);
  return refusal === undefined ? ok(request) : refused(refusal);
}

/**
 * Why this CLI's goal does not take `request` (`GoalControls`), in the person's
 * terms; undefined when it does.
 */
export function goalRefused(
  request: GoalRequest,
  controls: GoalControls,
): string | undefined {
  if (isOneOf(GOAL_PAUSES, request.kind) && !controls.pause)
    return "このエージェントの目標は一時停止・再開できません。止めるには /goal clear で外してください。";
  if (
    request.kind === "set" &&
    request.tokenBudget !== undefined &&
    !controls.budget
  )
    return controls.by === "devhub"
      ? `このエージェントは使ったトークン数を報告していないため、トークンの上限を守れません。${WITHOUT_BUDGET}`
      : `このエージェントの目標にはトークンの上限を付けられません。${WITHOUT_BUDGET}`;
  return undefined;
}

export function goalArgsOf(text: string): string | undefined {
  return slashArgs(text, GOAL_COMMAND);
}

/** The `/goal` line a request is, as the person would type it. */
export function goalLine(request: GoalRequest): string {
  if (request.kind !== "set") return `/${GOAL_COMMAND} ${request.kind}`;
  return request.tokenBudget === undefined
    ? `/${GOAL_COMMAND} ${request.objective}`
    : `/${GOAL_COMMAND} ${BUDGET_FLAG} ${request.tokenBudget} ${request.objective}`;
}

const STATUS_WORDS: Readonly<Record<GoalStatus, string>> = {
  active: "取り組み中",
  checking: "確認中…",
  paused: "一時停止中",
  blocked: "行き詰まり",
  "usage-limited": "使用上限で停止中",
  "budget-limited": "トークンの上限に到達",
  "check-waiting": "確認に失敗、再試行待ち",
  "check-failed": "確認に失敗",
  "check-limited": "確認回数の上限に到達",
  complete: "達成",
};

export function goalStatusWords(status: GoalStatus): string {
  return STATUS_WORDS[status];
}

/** Whether a goal in this status is over: nothing resumes it, only another goal. */
export function goalOver(status: GoalStatus): boolean {
  return (
    status === "complete" ||
    status === "budget-limited" ||
    status === "check-limited"
  );
}

/** Whether the Agent goes on toward a goal in this status by itself, now or once what holds it is over. */
export function goalGoesOn(status: GoalStatus): boolean {
  return (
    goalAtWork(status) ||
    status === "check-waiting" ||
    status === "usage-limited"
  );
}

/** Whether a goal in this status is being worked on now: the Agent at it, or its end being checked. */
export function goalAtWork(status: GoalStatus): boolean {
  return status === "active" || status === "checking";
}

/** Whether resuming a goal in this status is asking again for the check that could not be had. */
export function resumeChecksAgain(status: GoalStatus): boolean {
  return status === "check-failed" || status === "check-waiting";
}

export function goalActions(
  goal: AgentGoal,
  controls: GoalControls,
): readonly Exclude<GoalRequest["kind"], "set">[] {
  const pause = !controls.pause
    ? []
    : goalAtWork(goal.status)
      ? (["pause"] as const)
      : goalOver(goal.status)
        ? []
        : (["resume"] as const);
  return [...pause, "clear"];
}

export function goalFacts(
  goal: AgentGoal,
  controls: GoalControls | undefined,
  now: number,
): string | undefined {
  const parts: string[] = [];
  if (goal.retryAt !== undefined)
    parts.push(`次回 ${clockTime(goal.retryAt, now)}`);
  if (goal.tokensUsed !== undefined)
    parts.push(
      goal.tokenBudget === undefined
        ? tokenWords(goal.tokensUsed)
        : `${tokenCount(goal.tokensUsed)} / ${tokenWords(goal.tokenBudget)}`,
    );
  if (goal.timeUsedSeconds !== undefined)
    parts.push(timeLength(goal.timeUsedSeconds * 1000));
  // Met, what was unmet before it is no longer how it stands.
  const unmet =
    goal.status !== "complete" && goal.checks !== undefined && goal.checks > 0;
  if (controls?.by === "devhub")
    parts.push(
      unmet
        ? `DevHub が ${String(goal.checks)} 回確認して未達`
        : "DevHub が確認",
    );
  else if (unmet) parts.push(`${String(goal.checks)} 回の確認で未達`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/** Whether a request of a goal, or of a loop, has the Agent at work for it from here on. */
export function hasItWork(request: { readonly kind: string }): boolean {
  return request.kind === "set" || request.kind === "resume";
}

/** When DevHub looks whether a goal it keeps itself is met. */
export const GOAL_LOOKED_AT = "ターンが終わるたびに DevHub が達成したかを確認";
export const GOAL_NEEDS_TEXT = "--text に目標を付けてください";
