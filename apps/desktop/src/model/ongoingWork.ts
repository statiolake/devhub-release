/**
 * What is still ahead of an Agent between its turns: its loop and its goal,
 * which it goes on with by itself, the messages not delivered to it yet, and
 * what is written to it and not sent, where that ends with it. Closing it asks
 * first and names them, here in the one wording.
 *
 * An Agent opened again on its session has the first two back, stopped:
 * DevHub's own in its journal (`ConversationFacts.carries`), Codex's goal
 * paused before the close, and Claude's in its session, which goes on with the
 * next message. The messages are the Agent's alone and are gone with it.
 */

import { RECENTLY_CLOSED_LABEL } from "./recentlyClosed.js";
import { cutTo, firstSaid, NAME_CHARS } from "./cutText.js";
import { isFollowedKind, type AgentProfile } from "./agentProfile.js";
import type { Agent } from "./agent.js";
import type { Transcript } from "./conversation.js";
import { goalGoesOn } from "./goal.js";
import { loopGoesOn } from "./agentLoop.js";
import { countedWords } from "./amounts.js";

export const STANDING_NAMES = { loop: "繰り返し", goal: "目標" } as const;

export const PAUSE_LABEL = "一時停止";
export const RESUME_LABEL = "再開";

export interface OngoingWork {
  /** Each by its first words; absent while there is none that goes on. */
  readonly loop?: string | undefined;
  readonly goal?: string | undefined;
  /** How many messages wait to be delivered to it and end with it; absent: none. */
  readonly undelivered?: number | undefined;
  /** `Agent.draftEnds`. */
  readonly draftEnds?: true | undefined;
}

function nameOf(words: string): string {
  const line = firstSaid(words);
  // The lines left out are a cut too.
  return cutTo(line === words.trim() ? line : `${line}…`, NAME_CHARS);
}

export function ongoingWork(
  of: Pick<Transcript, "loop" | "goal">,
): OngoingWork {
  return {
    ...(of.loop !== undefined && loopGoesOn(of.loop)
      ? { loop: nameOf(of.loop.instruction) }
      : {}),
    ...(of.goal !== undefined && goalGoesOn(of.goal.status)
      ? { goal: nameOf(of.goal.objective) }
      : {}),
  };
}

/** To an Agent (`said`) and to the person (`shown`). */
export interface LossWords {
  readonly said: string;
  readonly shown: string;
}

/** Undefined: nothing goes on. */
export function ongoingLoss(of: OngoingWork): LossWords | undefined {
  const { loop, goal, undelivered, draftEnds } = of;
  const each = (
    say: (what: "loop" | "goal", name: string) => string,
    messages: string,
    draft: string,
    and: string,
  ) =>
    [
      ...(loop === undefined ? [] : [say("loop", loop)]),
      ...(goal === undefined ? [] : [say("goal", goal)]),
      ...(undelivered === undefined ? [] : [messages]),
      ...(draftEnds === undefined ? [] : [draft]),
    ].join(and);
  if (each(() => "-", "-", "-", "") === "") return undefined;
  return {
    said: each(
      (what, name) => `its ${what} "${name}" goes on`,
      `messages to it not delivered yet: ${String(undelivered)}`,
      "a draft to it is not sent",
      ", and ",
    ),
    shown: each(
      (what, name) => `${STANDING_NAMES[what]}「${name}」`,
      countedWords("まだ届いていないメッセージ", undelivered ?? 0),
      "送っていない下書き",
      "と",
    ),
  };
}

export type ClosingAgent = OngoingWork & {
  readonly profile: Pick<AgentProfile, "kind">;
};

/** By these fields alone: it is said to a page too. */
export function closingAgent({
  reading,
  profile,
  draftEnds,
}: Pick<Agent, "reading" | "profile" | "draftEnds">): ClosingAgent {
  const { loop, goal, undelivered } = reading;
  return {
    ...(loop === undefined ? {} : { loop }),
    ...(goal === undefined ? {} : { goal }),
    ...(undelivered === undefined ? {} : { undelivered }),
    ...(draftEnds === undefined ? {} : { draftEnds }),
    profile: { kind: profile.kind },
  };
}

const comesBack = (one: ClosingAgent): boolean =>
  isFollowedKind(one.profile.kind) && one.draftEnds === undefined;

export function agentsComeBack(agents: readonly ClosingAgent[]): string {
  const back = agents.filter(comesBack);
  const stays =
    back.length === 0
      ? ""
      : `${back.length === agents.length ? "" : "開き直せる"}会話は残り、「${RECENTLY_CLOSED_LABEL}」から開き直せます。`;
  return `${stays}${ongoingReturns(agents)}`;
}

/**
 * How they are once their Agents are opened again; those of an Agent that
 * leaves no session to go on with end here.
 */
export function ongoingReturns(agents: readonly ClosingAgent[]): string {
  const each = (of: typeof agents) => [
    ...(of.some((one) => one.loop !== undefined) ? [STANDING_NAMES.loop] : []),
    ...(of.some((one) => one.goal !== undefined) ? [STANDING_NAMES.goal] : []),
  ];
  const back = agents.filter(comesBack);
  const claudes = back.some(
    (one) => one.goal !== undefined && one.profile.kind === "claude",
  );
  const paused = each(
    back.map((one) =>
      one.profile.kind === "claude" ? { ...one, goal: undefined } : one,
    ),
  ).join("と");
  const over = each(agents.filter((one) => !comesBack(one))).join("と");
  return [
    paused === ""
      ? ""
      : `開き直すと、${paused}は${PAUSE_LABEL}していて、「${RESUME_LABEL}」を押すと続きます。`,
    claudes
      ? "Claude Code の目標は、開き直して次のメッセージを送ると続きます。"
      : "",
    over === ""
      ? ""
      : `会話を開き直せないエージェントの${over}は、ここで終わります。`,
    agents.some((one) => one.undelivered !== undefined)
      ? "まだ届いていないメッセージは送られず、開き直しても戻りません。"
      : "",
    agents.some((one) => one.draftEnds !== undefined)
      ? "送っていない下書きは、相手のセッションが分からないものは残らないことがあります。"
      : "",
  ].join("");
}
