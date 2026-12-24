/**
 * Words the person typed and has not sent: a draft (`docs/drafts.md`).
 */

import { everyOf } from "./everyOf.js";
import { randomHex } from "./randomHex.js";
import type { SessionId } from "./ids.js";
import type { TaskId, EscalationId } from "./orchestrationIds.js";
import type { SentImage } from "./conversation.js";

/**
 * What a draft's words are for. Each is one draft: the words of its one
 * field, never a form's put together, so that two pieces of one are always
 * joined as text (`draftOf`). It ends when it is
 * sent, when the person empties it, and when what it is for is gone.
 */
export type DraftFor =
  /** The Agent's composer. */
  | { readonly kind: "agent"; readonly agentId: string }
  /** The field of an Agent's `/btw` pane. */
  | { readonly kind: "aside"; readonly agentId: string }
  /** A subagent of the Agent's, by the call that spawned it. */
  | {
      readonly kind: "subagent";
      readonly agentId: string;
      readonly call: string;
    }
  /** The person's own words for a question of the Agent's request (`Question.id`). */
  | {
      readonly kind: "answer";
      readonly agentId: string;
      readonly request: string;
      readonly question: string;
    }
  /** The words that go with the choice of a request that takes some (`RequestChoice.takesText`). */
  | {
      readonly kind: "reason";
      readonly agentId: string;
      readonly request: string;
    }
  /**
   * What was written in a conversation whose Agent was closed: the CLI's
   * session, which another Agent can go on with, and the field (`DraftPart`, as
   * JSON). It is that Agent's then.
   */
  | {
      readonly kind: "closed";
      readonly cli: string;
      readonly session: SessionId;
      readonly part: string;
    }
  /** What was written in the group chat of a Workspace that was closed: its folder's (`locationKey`). */
  | { readonly kind: "closedGroup"; readonly place: string }
  /** The Workspace's group chat. */
  | { readonly kind: "group"; readonly workspaceId: string }
  | BoardDraftFor;

/** What is written on the Orchestrator's board. */
export type BoardDraftFor =
  /** The answer to an escalation, and the task it stands on. */
  | {
      readonly kind: "escalation";
      readonly escalation: EscalationId;
      readonly task: TaskId;
    }
  | { readonly kind: "instruction"; readonly task: TaskId }
  | { readonly kind: "newRequest" }
  /** The leader's memory rewritten, from the one whose digest is `digest`. */
  | { readonly kind: "leaderMemory"; readonly digest: string };

/** A picture attached to a draft, under the name its page gave it (`newDraftPictureId`). */
export interface DraftPicture {
  readonly id: string;
  readonly image: SentImage;
}

/** What an Agent's draft is once a message has left its field (`Drafts.sending`). */
export interface DraftLeft {
  readonly words: string;
  /**
   * The field's name, while it has not been told what draft there was: `words`
   * come after that (`Drafts.begin`).
   */
  readonly field?: string;
  /** The draft it was, by a page that may have been out of touch: it is another one, and stands, when it is not. */
  readonly from?: string;
}

/** A name for a picture: main knows by it which one is meant, however often it is told. */
export function newDraftPictureId(): string {
  return randomHex();
}

/** A draft as a field is given it. */
export interface Unsent {
  readonly words: string;
  readonly pictures: readonly DraftPicture[];
}

/** A draft of the board's, as main has it. */
export interface BoardDraft extends Unsent {
  readonly of: BoardDraftFor;
}

/** What an Agent's conversation has a field for, the Agent left out. */
export type DraftPart =
  Extract<DraftFor, { agentId: string }> extends infer Of
    ? Of extends DraftFor
      ? Omit<Of, "agentId">
      : never
    : never;

/** Which field of its Agent's conversation `of` is; undefined: it is no Agent's. */
export function draftPartOf(of: DraftFor): DraftPart | undefined {
  if (!("agentId" in of)) return undefined;
  const { agentId: _, ...part } = of;
  return part;
}

/** The draft of `part` of the Agent's conversation. */
export function draftIn(
  agentId: string,
  part: DraftPart = { kind: "agent" },
): DraftFor {
  return { ...part, agentId } as DraftFor;
}

/** What each kind names what it is for by. */
const NAMED_BY: {
  readonly [K in DraftFor["kind"]]: Readonly<
    Record<
      Exclude<keyof Extract<DraftFor, { kind: K }>, "kind">,
      "string" | "number"
    >
  >;
} = {
  agent: { agentId: "string" },
  aside: { agentId: "string" },
  subagent: { agentId: "string", call: "string" },
  answer: { agentId: "string", request: "string", question: "string" },
  reason: { agentId: "string", request: "string" },
  closed: { cli: "string", session: "string", part: "string" },
  closedGroup: { place: "string" },
  group: { workspaceId: "string" },
  escalation: { escalation: "number", task: "number" },
  instruction: { task: "number" },
  newRequest: {},
  leaderMemory: { digest: "string" },
};

/** `value` as what a draft is for; undefined: it is none. What else it holds is dropped. */
export function draftFor(value: unknown): DraftFor | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const given = value as Readonly<Record<string, unknown>>;
  const { kind } = given;
  if (typeof kind !== "string" || !Object.hasOwn(NAMED_BY, kind))
    return undefined;
  const names = Object.entries(NAMED_BY[kind as DraftFor["kind"]]);
  if (names.some(([name, type]) => typeof given[name] !== type))
    return undefined;
  return Object.fromEntries([
    ["kind", kind],
    ...names.map(([name]) => [name, given[name]]),
  ]) as unknown as DraftFor;
}

/** The one text for `of`, however it was put together: two are the same draft when theirs are. */
export function draftKey(of: DraftFor): string {
  return JSON.stringify(draftFor(of));
}

/** What the draft of `key` (`draftKey`) is for; undefined: it is no draft's. */
export function keyedDraft(key: string): DraftFor | undefined {
  try {
    return draftFor(JSON.parse(key));
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function isBoardDraft(of: DraftFor): of is BoardDraftFor {
  return BOARD_DRAFTS.some((kind) => kind === of.kind);
}

const BOARD_DRAFTS = everyOf<BoardDraftFor["kind"]>()([
  "escalation",
  "instruction",
  "newRequest",
  "leaderMemory",
]);

/**
 * The words of several pieces as one draft, in the order they would be sent, a
 * blank line between two. The page puts one together from its fields, and main
 * from what the page said and the messages on their way.
 */
export function draftOf(parts: readonly string[]): string {
  return parts.filter((words) => words.trim() !== "").join("\n\n");
}

/**
 * A field once `words` have come back to it: a message that could not be sent,
 * a rewound one's, a draft kept. They go ahead of what was typed since, and
 * the caret (`caret`, a place in `typed`) stays where it was in that.
 */
export function cameBack(
  words: string,
  typed: string,
  caret: number,
): { readonly text: string; readonly caret: number } {
  const text = draftOf([words, typed]);
  return { text, caret: text.length - typed.length + caret };
}
