/**
 * What the answers of a request's card are called, the same whichever CLI asks.
 * An adapter gives each its own `id`, and says when the CLI takes words with
 * it. (A choice only one CLI has, a rule it suggests, is that adapter's to
 * word.)
 */

import type { RequestChoice } from "./conversation.js";

/** To the person and to an Agent. */
export const PERMISSION_ASKED = "許可の確認";

/** What an Agent is told of a request it cannot answer. */
export const ANSWERED_IN_DEVHUB = "DevHub で答えるもの";

/**
 * The answer of `choices` that denies and carries words to the Agent; none: its
 * CLI has no such one.
 */
export function denialWithWords(
  choices: readonly RequestChoice[],
): RequestChoice | undefined {
  return choices.find((one) => one.tone === "deny" && one.takesText);
}

/**
 * Whether `text` has nowhere to go with `choice`: words said there are refused,
 * or go another way.
 */
export const cannotTake = (
  choice: RequestChoice,
  text: string | undefined,
): boolean => text !== undefined && !choice.takesText;

type Answer = Omit<RequestChoice, "id">;

const answer = (tone: RequestChoice["tone"], label: string): Answer => ({
  label,
  tone,
  takesText: false,
});

export const ALLOW_ONCE = answer("allow", "今回だけ許可");
/** Lets the asker act in the pane from here on (`pane share` does it unasked). */
export const ALLOW_IN_PANE = answer(
  "allow",
  "この相手にはこのペーンをいつも許可",
);
export const ALLOW_FOR_TURN = answer("allow", "このターンで許可");
export const ALLOW_FOR_SESSION = answer("allow", "このセッションで許可");
export const DENY = answer("deny", "拒否");
export const DENY_AND_STOP = answer("deny", "拒否してターンを停止");
export const CANCEL = answer("neutral", "キャンセル");

/** A plan is agreed to or sent back, not run once. */
export const PLAN_ASKED = "この計画で進めますか？";
export const PLAN_AGREED = answer("allow", "この計画で進める");
export const PLAN_SENT_BACK = answer("deny", "計画を直してもらう");
