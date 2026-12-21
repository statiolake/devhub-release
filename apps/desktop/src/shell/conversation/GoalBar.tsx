/**
 * The Agent's goal, over the composer while it has one (`model/goal.ts`):
 * the objective, its status, what it has spent, and the requests the CLI
 * takes about it now (pause, resume, clear) as buttons, each the same goal
 * request `/goal pause` and the others make.
 *
 * Only what the CLI last reported is drawn (`Transcript.goal`); nothing here
 * is DevHub's own. Spending is drawn for the goal alone: it is how far the
 * Agent has got on its own, which decides whether the person steps in.
 */

import type { GoalControls, AgentGoal, GoalRequest } from "../../model/goal";
import { goalActions, goalDuration, goalStatusWords } from "../../model/goal";
import { tokenCount } from "../components/sidebar/promptCacheFacts";
import { useConversationActions } from "./ConversationContext";

const ACTION_WORDS: Readonly<
  Record<Exclude<GoalRequest["action"], "set">, string>
> = {
  pause: "一時停止",
  resume: "再開",
  clear: "外す",
};

/** What the goal has spent, as one line: `12k / 200k トークン · 8 分`, `3 回の確認`. */
export function goalSpent(goal: AgentGoal): string | undefined {
  const parts: string[] = [];
  if (goal.tokensUsed !== undefined)
    parts.push(
      goal.tokenBudget === undefined
        ? `${tokenCount(goal.tokensUsed)} トークン`
        : `${tokenCount(goal.tokensUsed)} / ${tokenCount(goal.tokenBudget)} トークン`,
    );
  if (goal.timeUsedSeconds !== undefined)
    parts.push(goalDuration(goal.timeUsedSeconds));
  if (goal.checks !== undefined && goal.checks > 0)
    parts.push(`${goal.checks} 回の確認で未達`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

export function GoalBar({
  goal,
  controls,
}: {
  readonly goal: AgentGoal | undefined;
  readonly controls: GoalControls | undefined;
}) {
  const { goal: ask, reportFailure } = useConversationActions();
  if (goal === undefined) return null;
  const spent = goalSpent(goal);
  const actions = controls === undefined ? [] : goalActions(goal, controls);
  return (
    <div
      className="conversation-goal"
      role="status"
      aria-label={`目標 (${goalStatusWords(goal.status)}): ${goal.objective}`}
      data-status={goal.status}
    >
      <div className="conversation-goal-head">
        <span className="conversation-goal-mark" aria-hidden="true" />
        <span className="conversation-goal-status">
          目標 · {goalStatusWords(goal.status)}
        </span>
        {spent === undefined ? null : (
          <span className="conversation-goal-spent">{spent}</span>
        )}
        {actions.map((action) => (
          <button
            key={action}
            type="button"
            className="mac-button"
            data-size="small"
            onClick={() => {
              void ask({ action }).catch(reportFailure);
            }}
          >
            {ACTION_WORDS[action]}
          </button>
        ))}
      </div>
      <div className="conversation-goal-objective" title={goal.objective}>
        {goal.objective}
      </div>
      {goal.lastReason === undefined ? null : (
        <div className="conversation-goal-reason" title={goal.lastReason}>
          {goal.lastReason}
        </div>
      )}
    </div>
  );
}
