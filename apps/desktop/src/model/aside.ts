export const ASK_IT_AGAIN = "もう一度聞いてください。";

/**
 * 横の質問 (`/btw`): a question asked beside an Agent's conversation, answered
 * from that conversation without touching it (`docs/agent-gui.md`, "A
 * question on the side").
 *
 * The questions and their answers are DevHub's own (`Transcript.asides`): no
 * CLI keeps them, none is an entry of the conversation, and the Agent is
 * never told of them. Each question is answered on its own, from the
 * conversation as it is then and the earlier questions and answers given with
 * it, so nothing runs between two of them.
 */

/** What it is called wherever it is named. */
export const ASIDES_NAME = "横の質問";

/**
 * How long a question may take. An answer is one request to the model, but on
 * a cold cache it reads the whole conversation again first.
 */
export const ASIDE_TIMEOUT_MS = 5 * 60_000;

/** How a session's side questions are answered, as its adapter says (`AsideControls`). */
export type AsideWay =
  /** The session's own CLI is asked (`ConversationCommand`'s `aside`), and answers with an `aside-answer`. */
  | "request"
  /** DevHub starts a session of its own, forked off this one, that answers and ends. */
  | "fork";

/** What the one that answers may do beside answering. */
export type AsideTools =
  /** Nothing: it answers from the conversation alone. */
  | "none"
  /** Read files, and change nothing. */
  | "read";

/** A session whose side questions are answered: how, and by one that may do what. */
export interface AsideControls {
  readonly way: AsideWay;
  readonly tools: AsideTools;
}

/** What became of a question. */
export type AsideOutcome =
  | { readonly kind: "answered"; readonly answer: string }
  /** Not answered, and why, in the person's words. */
  | { readonly kind: "failed"; readonly reason: string };

export interface Aside {
  readonly id: string;
  readonly question: string;
  /** Who asked, when it was not the person in the pane: an Agent's name. */
  readonly by: string | undefined;
  /** When it was asked, in ms since the epoch. */
  readonly at: number;
  /** Undefined while it is waiting for its answer. */
  readonly outcome: AsideOutcome | undefined;
}

/** Whether an aside still waits for its answer. */
export function awaitsAnswer(aside: Aside): boolean {
  return aside.outcome === undefined;
}

/** Why a question has no answer: `who`, that was to answer it, stopped. */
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

/** `asides` with `aside` in it: in the place of the one with its id, or last. */
export function withAside(
  asides: readonly Aside[],
  aside: Aside,
): readonly Aside[] {
  return asides.some((each) => each.id === aside.id)
    ? asides.map((each) => (each.id === aside.id ? aside : each))
    : [...asides, aside];
}
