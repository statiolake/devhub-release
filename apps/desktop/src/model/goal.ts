/**
 * An Agent's goal: an objective its CLI keeps working toward across turns,
 * by itself, until it is met, paused, cleared or out of budget.
 *
 * Both CLIs have one, each its own (`docs/agent-gui.md`, "A goal"):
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
 *
 * The goal is the CLI's: DevHub keeps no copy of it beyond the last report
 * (`Transcript.goal`), and sets, pauses or clears it only by asking the CLI
 * (`GoalRequest`). This module is the one reading of a `/goal` line, for the
 * composer and `devhub --tell agent goal` alike, and the one wording of a
 * goal's status.
 */

/** A goal's status, one vocabulary for both CLIs (Codex's `ThreadGoalStatus`). */
export type GoalStatus =
  | "active"
  | "paused"
  | "blocked"
  | "usage-limited"
  | "budget-limited"
  | "complete";

export interface AgentGoal {
  /** Codex's objective, Claude's condition: the person's own words. */
  readonly objective: string;
  /** Claude's goal is `active` while it is set: it reports no other status. */
  readonly status: GoalStatus;
  /** Tokens spent on it so far (Codex). */
  readonly tokensUsed: number | undefined;
  /** The most it may spend (Codex), when one was given. */
  readonly tokenBudget: number | undefined;
  /** Seconds of work spent on it so far (Codex). */
  readonly timeUsedSeconds: number | undefined;
  /** How many checks found the condition unmet (Claude's `iterations`). */
  readonly checks: number | undefined;
  /** Why the last check found it unmet, in the check's words (Claude). */
  readonly lastReason: string | undefined;
}

/**
 * What the person can ask of the Agent's goal beyond setting and clearing
 * it, as its CLI allows. Absent (`SessionFacts.goals`) for a CLI that has no
 * goal.
 */
export interface GoalControls {
  /** Pause and resume (Codex). Claude pauses by itself and goes on with the next message. */
  readonly pause: boolean;
  /** A token budget (Codex). */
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
    return "このエージェントの目標にはトークンの上限を付けられません。--budget を外して送り直してください。";
  return undefined;
}

/**
 * The words after `/goal` when `text` is a `/goal` line — the command as
 * its first word, alone or followed by whitespace — else undefined.
 */
export function goalArgsOf(text: string): string | undefined {
  const found = new RegExp(`^\\s*/${GOAL_COMMAND}(?:\\s+|$)`, "u").exec(text);
  return found === null ? undefined : text.slice(found[0].length);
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
  paused: "一時停止中",
  blocked: "行き詰まり",
  "usage-limited": "利用上限で停止中",
  "budget-limited": "トークンの上限に到達",
  complete: "達成",
};

/** A status as the person reads it. */
export function goalStatusWords(status: GoalStatus): string {
  return STATUS_WORDS[status];
}

/** The requests a goal in this status offers as buttons, in the order they are drawn. */
export function goalActions(
  goal: AgentGoal,
  controls: GoalControls,
): readonly Exclude<GoalRequest["action"], "set">[] {
  const pause = !controls.pause
    ? []
    : goal.status === "active"
      ? (["pause"] as const)
      : goal.status === "complete" || goal.status === "budget-limited"
        ? []
        : (["resume"] as const);
  return [...pause, "clear"];
}

/** Seconds as the person reads a duration: `45 秒`, `12 分`, `3 時間 5 分`. */
export function goalDuration(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < 60) return `${whole} 秒`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0
    ? `${hours} 時間`
    : `${hours} 時間 ${minutes % 60} 分`;
}
