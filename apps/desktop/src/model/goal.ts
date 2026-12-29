/**
 * An Agent's goal: an objective it keeps working toward across turns, by
 * itself, until it is met, paused, cleared or out of budget.
 *
 * Every GUI Agent has one, set, drawn and asked about the same way
 * (`docs/agent-gui.md`, "A goal"); whose it is differs (`GoalControls.by`):
 *
 * - Codex's thread goal (`thread/goal/set`, `thread/goal/clear`, and the
 *   `thread/goal/updated` and `thread/goal/cleared` notifications of
 *   app-server): an objective with a status, the tokens and time spent on it
 *   and an optional token budget. While it is active and the thread is idle,
 *   Codex starts the next turn itself.
 * - Claude Code's `/goal <condition>`: a condition a check reads each time
 *   Claude would stop, sending it back to work while it is not met. The CLI
 *   reports it as `active_goal` (the condition, how many checks found it
 *   unmet, and the last one's reason), and `null` once it is cleared or met.
 * - DevHub's own, for a CLI that has none (ACP): its keeper
 *   (`main/agent/conversation/goalKeeper.ts`) has `quick_text` judge the
 *   conversation after each turn and sends the Agent back to work.
 *
 * A CLI's goal is the CLI's: DevHub keeps no copy of it beyond the last
 * report (`Transcript.goal`), and sets, pauses or clears it only by asking
 * the CLI (`GoalRequest`). This module is the one reading of a `/goal` line,
 * for the composer and `devhub --tell agent goal` alike, and the one wording
 * of a goal's status.
 */

import { slashArgs } from "./slashLine.js";
import { timeLength, tokenCount, tokenWords } from "./amounts.js";
import { clockTime } from "./clockTime.js";

const WITHOUT_BUDGET = "--budget を外して送り直してください。";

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
  /** Tokens spent on it so far (Codex, DevHub's where the CLI reports them). */
  readonly tokensUsed: number | undefined;
  /** The most it may spend, when one was given. */
  readonly tokenBudget: number | undefined;
  /** Seconds of work spent on it so far (Codex). */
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
  /** Pause and resume (Codex, DevHub). Claude pauses by itself and goes on with the next message. */
  readonly pause: boolean;
  /** A token budget: Codex, and DevHub's where the CLI reports what a turn spent. */
  readonly budget: boolean;
}

/** What the person asks of the goal: the one shape the composer, the buttons and `--tell` send. */
export type GoalRequest =
  | {
      readonly action: "set";
      readonly objective: string;
      /** The most it may spend; undefined for none. Only where `GoalControls.budget`. */
      readonly tokenBudget: number | undefined;
    }
  | { readonly action: "pause" }
  | { readonly action: "resume" }
  | { readonly action: "clear" };

/** The command's name, typed after `/`. */
export const GOAL_COMMAND = "goal";

export const GOAL_USAGE = "/goal <目標> で目標を決め、/goal clear で外します。";

const BUDGET_FLAG = "--budget";

/** What may follow `/goal`, by what the goal takes. */
export function goalHint(controls: GoalControls): string {
  return [
    `${controls.budget ? `[${BUDGET_FLAG} <トークン数>] ` : ""}<目標>`,
    ...(controls.pause ? ["pause", "resume"] : []),
    "clear",
  ].join(" | ");
}

/**
 * The words after `/goal`, as a request: `clear`, `pause` and `resume`
 * alone (in any case) are those; anything else is the objective, after an
 * optional `--budget <tokens>` (a whole number) first. `refused` says why a
 * line asks for nothing this CLI's goal does, in the person's terms.
 */
export function goalRequestOf(
  args: string,
  controls: GoalControls,
):
  | { readonly request: GoalRequest; readonly refused?: never }
  | { readonly refused: string; readonly request?: never } {
  const words = args.trim();
  const word = words.toLowerCase();
  if (word === "") return { refused: `目標を書いてください。${GOAL_USAGE}` };
  if (word === "clear") return { request: { action: "clear" } };
  if (word === "pause" || word === "resume")
    return checked({ action: word }, controls);
  const budget = new RegExp(`^${BUDGET_FLAG}(?:=|\\s+)(\\S+)\\s*`, "u").exec(
    words,
  );
  if (budget === null) {
    if (words.startsWith(BUDGET_FLAG))
      return {
        refused: `${BUDGET_FLAG} にはトークン数を続けてください (例: /goal ${BUDGET_FLAG} 200000 <目標>)。`,
      };
    return {
      request: { action: "set", objective: words, tokenBudget: undefined },
    };
  }
  const tokens = budget[1]!;
  if (!/^[1-9][0-9]*$/u.test(tokens) || !Number.isSafeInteger(Number(tokens)))
    return {
      refused: `${BUDGET_FLAG} のトークン数は 1 以上の整数にしてください (${JSON.stringify(tokens)} は読めません)。`,
    };
  const objective = words.slice(budget[0].length).trim();
  if (objective === "")
    return { refused: `上限のあとに目標を書いてください。${GOAL_USAGE}` };
  return checked(
    { action: "set", objective, tokenBudget: Number(tokens) },
    controls,
  );
}

function checked(
  request: GoalRequest,
  controls: GoalControls,
): { readonly request: GoalRequest } | { readonly refused: string } {
  const refused = goalRefused(request, controls);
  return refused === undefined ? { request } : { refused };
}

/**
 * Why this CLI's goal does not take `request` (`GoalControls`), in the
 * person's terms; undefined when it does. The one check, wherever a request
 * comes from (the composer, `--tell`).
 */
export function goalRefused(
  request: GoalRequest,
  controls: GoalControls,
): string | undefined {
  if (
    (request.action === "pause" || request.action === "resume") &&
    !controls.pause
  )
    return "このエージェントの目標は一時停止・再開できません。止めるには /goal clear で外してください。";
  if (
    request.action === "set" &&
    request.tokenBudget !== undefined &&
    !controls.budget
  )
    return controls.by === "devhub"
      ? `このエージェントは使ったトークン数を報告していないため、トークンの上限を守れません。${WITHOUT_BUDGET}`
      : `このエージェントの目標にはトークンの上限を付けられません。${WITHOUT_BUDGET}`;
  return undefined;
}

/**
 * The words after `/goal` when `text` is a `/goal` line — the command as
 * its first word, alone or followed by whitespace — else undefined.
 */
export function goalArgsOf(text: string): string | undefined {
  return slashArgs(text, GOAL_COMMAND);
}

/** The `/goal` line a request is, as the person would type it (Claude's CLI is sent this). */
export function goalLine(request: GoalRequest): string {
  if (request.action !== "set") return `/${GOAL_COMMAND} ${request.action}`;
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

/** A status as the person reads it. */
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

/** The requests a goal in this status offers as buttons, in the order they are drawn. */
export function goalActions(
  goal: AgentGoal,
  controls: GoalControls,
): readonly Exclude<GoalRequest["action"], "set">[] {
  const pause = !controls.pause
    ? []
    : goalAtWork(goal.status)
      ? (["pause"] as const)
      : goalOver(goal.status)
        ? []
        : (["resume"] as const);
  return [...pause, "clear"];
}

/** When its failed check is tried again, and what the goal has spent, as one line: `12k / 200k トークン · 8 分`, `3 回の確認で未達`, `DevHub が確認`. */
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
export function hasItWork(request: { readonly action: string }): boolean {
  return request.action === "set" || request.action === "resume";
}
