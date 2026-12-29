/**
 * What a conversation is doing, in one word: the first of these that holds.
 * Whoever decides something by it — its status, whether a message goes now,
 * whether its CLI may sleep, what a loop waits for — asks this one ladder how
 * far it is clear (`clearOf`), and adds only what is its own.
 */

import type { AgentLaunch } from "./agentLaunch.js";
import type { AgentStanding } from "./agentReading.js";
import { heldFirst, turnOf, type Transcript, isGoing } from "./conversation.js";

const LADDER = [
  /** Its CLI has not said it is there yet. */
  "unread",
  /** It takes nothing more (`ConversationFailure`). */
  "broken",
  /** It waits for the person's answer, mid-turn or not. */
  "asked",
  /** Its CLI is being started again or taken back. */
  "changing",
  /** A turn runs. */
  "turn",
  /** A held message is on its way to start one. */
  "going",
  /** What is held comes before anything else (`heldFirst`). */
  "held",
  /** A message is written that the CLI has not taken, though it says no turn runs. */
  "written",
  /** Nothing but what the Agent left running apart from its turn. */
  "background",
  /** Nothing at all. */
  "rest",
] as const;

export type Standing = (typeof LADDER)[number];

/** How `transcript` stands: the one reading of it, the engine's, main's and the page's. */
export function standingOf(transcript: Transcript): Standing {
  const { state, requests, pending, sending, backgroundTasks } = transcript;
  if (state.phase === "connecting") return "unread";
  if (state.phase === "broken") return "broken";
  if (requests.length > 0) return "asked";
  if (state.turn === "rewinding") return "changing";
  if (turnOf(state) === "running") return "turn";
  if (pending.some(isGoing)) return "going";
  if (heldFirst(pending)) return "held";
  if (sending.length > 0) return "written";
  return backgroundTasks.length > 0 ? "background" : "rest";
}

/**
 * Whether nothing is going on in the conversation, nor at DevHub for it: an
 * MCP sign-in runs for the person, a resume after a usage limit is set.
 */
export function atRest(transcript: Transcript): boolean {
  return (
    standingOf(transcript) === "rest" &&
    transcript.mcpSignIn?.phase !== "running" &&
    transcript.limitResume?.kind !== "scheduled"
  );
}

/**
 * Whether a conversation that stands so is past `rung`: neither that nor
 * anything before it holds. Clear of `turn`, it takes a message, which starts
 * a turn; clear of `held`, one sent now is the next to go; clear of
 * `written`, what DevHub says by itself starts a turn.
 */
export function clearOf(rung: Standing, standing: Standing): boolean {
  return LADDER.indexOf(standing) > LADDER.indexOf(rung);
}

/** Whether a conversation that stands so has something to stop: a turn, a question, or a message on its way to start a turn. */
export function mayStop(standing: Standing): boolean {
  return (
    standing === "asked" ||
    standing === "turn" ||
    standing === "going" ||
    standing === "written"
  );
}

/** Why what an Agent whose CLI is still being started does cannot be stopped. */
export const NOT_STARTED_YET = "まだ起動していません。起動すると停止できます。";
const NOTHING_RUNS = "いまは何も処理していません。";

/** Why an Agent has nothing a Stop stops now, as the person reads it; undefined: it has (`mayStop`). */
export function whyNotStopped({
  launch,
  standing,
}: {
  readonly launch?: Pick<AgentLaunch, "kind"> | undefined;
  readonly standing?: Pick<AgentStanding, "at"> | undefined;
}): string | undefined {
  if (launch !== undefined)
    return launch.kind === "failed" ? NOTHING_RUNS : NOT_STARTED_YET;
  if (standing !== undefined && mayStop(standing.at)) return undefined;
  switch (standing?.at) {
    case "changing":
      return "会話を巻き戻しています。終わるまで停止できません。";
    case "background":
      return "ターンは終わっています。残っているバックグラウンドの作業は、開いて、その一覧から停止します。";
    default:
      return NOTHING_RUNS;
  }
}
