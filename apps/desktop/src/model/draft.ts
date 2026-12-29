/**
 * Words the person typed and has not sent: a draft (`docs/drafts.md`).
 */

import { jsonIn } from "./jsonValue.js";
import { AGENT_PROFILE_KINDS, type AgentProfileKind } from "./agentProfile.js";
import { isOneOf } from "./oneOf.js";
import { agentIdWritten, workspaceIdWritten } from "./ids.js";
import { isRecord } from "./record.js";
import { everyOf } from "./everyOf.js";
import { randomHex } from "./randomHex.js";
import type { AskOf } from "./condition.js";
import type { SessionId, AgentId, WorkspaceId } from "./ids.js";
import type { TaskId, EscalationId } from "./orchestrationIds.js";
import type { SentImage, EntryId } from "./conversation.js";

/** A conversation as its CLI keeps it: what another Agent can go on with. */
export interface CliSession {
  readonly cli: AgentProfileKind;
  readonly session: SessionId;
}

/**
 * What a draft's words are for. Each is one draft: the words of its one
 * field, never a form's put together, so that two pieces of one are always
 * joined as text (`draftOf`). It ends when it is
 * sent, when the person empties it, and when what it is for is gone.
 */
type AgentDraftFor =
  /** The Agent's composer. */
  | { readonly kind: "agent"; readonly agentId: AgentId }
  /** The field of an Agent's `/btw` pane. */
  | { readonly kind: "aside"; readonly agentId: AgentId }
  /** A subagent of the Agent's, by the call that spawned it. */
  | {
      readonly kind: "subagent";
      readonly agentId: AgentId;
      readonly call: EntryId;
    }
  /** The person's own words for a question of the Agent's request (`Question.id`). */
  | (AskOf & { readonly kind: "answer"; readonly question: string })
  /** The words that go with the choice of a request that takes some (`RequestChoice.takesText`). */
  | (AskOf & { readonly kind: "reason" });

export type DraftFor =
  | AgentDraftFor
  /**
   * What was written in a conversation whose Agent was closed: the CLI's
   * session, which another Agent can go on with, and the field. It is that
   * Agent's then.
   */
  | (CliSession & { readonly kind: "closed"; readonly part: DraftPart })
  /** What was written in the group chat of a Workspace that was closed: its folder's (`locationKey`). */
  | { readonly kind: "closedGroup"; readonly place: string }
  /** The Workspace's group chat. */
  | { readonly kind: "group"; readonly workspaceId: WorkspaceId }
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
export type DraftPart = AgentDraftFor extends infer Of
  ? Of extends AgentDraftFor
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
  agentId: AgentId,
  part: DraftPart = { kind: "agent" },
): DraftFor {
  return { ...part, agentId } as DraftFor;
}

const isText = (value: unknown) => typeof value === "string";
const isNumber = (value: unknown) => typeof value === "number";
const isAgent = (value: unknown) => agentIdWritten(value) !== undefined;
const isProfileKind = (value: unknown) => isOneOf(AGENT_PROFILE_KINDS, value);
const isWorkspace = (value: unknown) => workspaceIdWritten(value) !== undefined;

const isPart = (value: unknown) => partOf(value) !== undefined;

/** What each kind names what it is for by, and what that is. */
const NAMED_BY: {
  readonly [K in DraftFor["kind"]]: Readonly<
    Record<
      Exclude<keyof Extract<DraftFor, { kind: K }>, "kind">,
      (value: unknown) => boolean
    >
  >;
} = {
  agent: { agentId: isAgent },
  aside: { agentId: isAgent },
  subagent: { agentId: isAgent, call: isText },
  answer: { agentId: isAgent, request: isText, question: isText },
  reason: { agentId: isAgent, request: isText },
  closed: { cli: isProfileKind, session: isText, part: isPart },
  closedGroup: { place: isText },
  group: { workspaceId: isWorkspace },
  escalation: { escalation: isNumber, task: isNumber },
  instruction: { task: isNumber },
  newRequest: {},
  leaderMemory: { digest: isText },
};

/** `value` as what a draft is for; undefined: it is none. What else it holds is dropped. */
export function draftFor(value: unknown): DraftFor | undefined {
  return named(value, () => true) as DraftFor | undefined;
}

/** `value` as a field of an Agent's conversation; undefined: it is none. */
function partOf(value: unknown): DraftPart | undefined {
  const part = named(value, (name) => name !== "agentId");
  return part !== undefined && "agentId" in NAMED_BY[part.kind]
    ? (part as DraftPart)
    : undefined;
}

/** `value`'s kind and what names it, of the names that `asked` for; undefined: they are not there. */
function named(
  value: unknown,
  asked: (name: string) => boolean,
): { readonly kind: DraftFor["kind"] } | undefined {
  if (!isRecord(value)) return undefined;
  const given = value as Readonly<Record<string, unknown>>;
  const { kind } = given;
  if (typeof kind !== "string" || !Object.hasOwn(NAMED_BY, kind))
    return undefined;
  const names = Object.entries(NAMED_BY[kind as DraftFor["kind"]]).filter(
    ([name]) => asked(name),
  );
  if (names.some(([name, is]) => !is(given[name]))) return undefined;
  return {
    kind: kind as DraftFor["kind"],
    ...Object.fromEntries(names.map(([name]) => [name, given[name]])),
  };
}

/**
 * The one text for `of`, however it was put together: two are the same draft
 * when theirs are. The drafts' file names each by it (`keyedDraft` reads it),
 * the field of a closed Agent's as text of its own in it.
 */
export function draftKey(of: DraftFor): string {
  const its = draftFor(of);
  return JSON.stringify(
    its?.kind === "closed"
      ? { ...its, part: JSON.stringify(partOf(its.part)) }
      : its,
  );
}

/** What the draft the file names `key` (`draftKey`) is for; undefined: it is no draft's. */
export function keyedDraft(key: string): DraftFor | undefined {
  const its = jsonIn(key);
  return draftFor(
    isRecord(its) && its["kind"] === "closed" && typeof its["part"] === "string"
      ? { ...its, part: jsonIn(its["part"]) }
      : its,
  );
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

/** A draft's text, and where the caret is in it. */
export interface CaretText {
  readonly text: string;
  readonly caret: number;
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
): CaretText {
  const text = draftOf([words, typed]);
  return { text, caret: text.length - typed.length + caret };
}

/** The words of a field what was `kept` of it is brought to: ahead of what it holds, or `instead` of it. */
export const brought =
  (kept: string, instead: boolean) =>
  (now: string): string =>
    draftOf([kept, instead ? "" : now]);

/** The words of a field `sent` from it has got through: none, unless others were written since. */
export const unlessSent =
  (sent: string) =>
  (now: string): string =>
    now === sent ? "" : now;

/** Whether a message of `words` and `pictures` says nothing: there is none to send, nor to keep. */
export const saysNothing = (
  words: string,
  pictures: readonly unknown[],
): boolean => words.trim() === "" && pictures.length === 0;
