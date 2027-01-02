export const ASK_IT_AGAIN = "もう一度聞いてください。";

/**
 * 横の質問 (`agent ask`): a question asked beside an Agent's conversation
 * (`docs/agent-gui.md`, "A question on the side").
 *
 * The questions and their answers are DevHub's own (`Transcript.asides`): no
 * CLI keeps them, and none is an entry of the conversation.
 */

export const ASIDES_NAME = "横の質問";

/**
 * How long a question may take. An answer is one request to the model, but on
 * a cold cache it reads the whole conversation again first.
 */
export const ASIDE_TIMEOUT_MS = 5 * 60_000;

export type AsideWay =
  /** The session's own CLI is asked, and answers with an `aside-answer`. */
  | "request"
  /** DevHub starts a session of its own, forked off this one, that answers and ends. */
  | "fork";

export type AsideTools =
  | "none"
  /** Read files, and change nothing. */
  | "read";

export interface AsideControls {
  readonly way: AsideWay;
  readonly tools: AsideTools;
}

export type AsideOutcome =
  | { readonly kind: "answered"; readonly answer: string }
  /** Not answered, and why, in the person's words. */
  | { readonly kind: "failed"; readonly reason: string };

export interface Aside {
  readonly id: string;
  readonly question: string;
  /** An Agent's name, when it was not the person in the pane. */
  readonly by: string | undefined;
  readonly at: number;
  readonly outcome: AsideOutcome | undefined;
}

export function awaitsAnswer(aside: Aside): boolean {
  return aside.outcome === undefined;
}

/** `who` was to answer it. */
export function stoppedBeforeAnswer(who: string): string {
  return `答えが届く前に ${who} が止まりました。${ASK_IT_AGAIN}`;
}

/** `aside` once nobody waits for its answer any more: one without it says so. */
export function asideLeft(aside: Aside): Aside {
  return awaitsAnswer(aside)
    ? {
        ...aside,
        outcome: {
          kind: "failed",
          reason: stoppedBeforeAnswer("DevHub かエージェント"),
        },
      }
    : aside;
}

/** An answered question, as the next one is given it. */
export interface AsidePair extends Pick<Aside, "question"> {
  readonly answer: string;
}

export function withAside(
  asides: readonly Aside[],
  aside: Aside,
): readonly Aside[] {
  return asides.some((each) => each.id === aside.id)
    ? asides.map((each) => (each.id === aside.id ? aside : each))
    : [...asides, aside];
}
