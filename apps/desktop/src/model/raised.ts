/**
 * What is raised to the person on a task: an escalation or a trouble (困りごと).
 * Each has a row of numbers of its own, so a number alone names neither.
 */

import type { Escalation } from "./escalations.js";
import type { EscalationId, TroubleId } from "./ids.js";
import {
  type EscalationNumber,
  type TroubleNumber,
  typedNumber,
} from "./orchestrationNumbers.js";
import type { Trouble } from "./troubles.js";

export type Raised =
  | { readonly kind: "escalation"; readonly id: EscalationId }
  | { readonly kind: "trouble"; readonly id: TroubleId };

export type RaisedKind = Raised["kind"];

/** What a person and an Agent call it. */
export type RaisedLabel =
  | { readonly kind: "escalation"; readonly number: EscalationNumber }
  | { readonly kind: "trouble"; readonly number: TroubleNumber };

const SPELLED: Readonly<Record<RaisedKind, string>> = {
  escalation: "!",
  trouble: "trouble ",
};

export function isRaisedKind(value: unknown): value is RaisedKind {
  return typeof value === "string" && Object.hasOwn(SPELLED, value);
}

/**
 * `!N`, `trouble N`: as an agent, the command line, the log and DevHub's own
 * records have it.
 */
export function raisedRef({ kind, number }: RaisedLabel): string {
  return `${SPELLED[kind]}${String(number)}`;
}

export const escalationRef = (number: EscalationNumber): string =>
  raisedRef({ kind: "escalation", number });

/**
 * No space stands before the title: `!N 「…」` is an answer to it, in the
 * person's words (`answerQuote`).
 */
export const raisedTag = (
  one: RaisedLabel & { readonly title: string },
): string => `${raisedRef(one)}「${one.title}」`;

export const escalationTag = ({
  number,
  title,
}: Pick<Escalation, "number" | "title">): string =>
  raisedTag({ kind: "escalation", number, title });

export const troubleTag = ({
  number,
  title,
}: Pick<Trouble, "number" | "title">): string =>
  raisedTag({ kind: "trouble", number, title });

export const escalationLabel = (
  one: Pick<Escalation, "number" | "title">,
): string => `${escalationRef(one.number)} ${one.title}`;

export const troubleRef = (number: TroubleNumber): string =>
  raisedRef({ kind: "trouble", number });

/** As the person reads it, on the board and in a notification. */
export function raisedMark(one: RaisedLabel): string {
  return one.kind === "trouble"
    ? `困りごと ${String(one.number)}`
    : raisedRef(one);
}

/** `by`: the approval that says so, as its reader writes it. */
export const ciMutedWords = (by: string): string =>
  `CI の失敗は通知しない（${by} で承認、失敗が一度消えるまで）`;

const TYPED: Readonly<Record<RaisedKind, RegExp>> = {
  escalation: /^(?:!|#|e|E|esc=)?(\d+)$/u,
  trouble: /^(?:trouble )?(\d+)$/u,
};

/**
 * The reference `text` is, as `raisedRef` spells it; with `meant`, as one of
 * that kind is typed, where a bare number is one too.
 */
export function readRaised<K extends RaisedKind = RaisedKind>(
  text: string,
  meant?: K,
): Extract<RaisedLabel, { kind: K }> | undefined;
export function readRaised(
  text: string,
  meant?: RaisedKind,
): RaisedLabel | undefined {
  const typed = text.trim();
  const kind =
    meant ??
    (Object.keys(SPELLED) as RaisedKind[]).find((one) =>
      typed.startsWith(SPELLED[one]),
    );
  if (kind === undefined) return undefined;
  const digits = TYPED[kind].exec(typed)?.[1] ?? "";
  if (kind === "escalation") {
    const number = typedNumber<EscalationNumber>(digits);
    return number === undefined ? undefined : { kind, number };
  }
  const number = typedNumber<TroubleNumber>(digits);
  return number === undefined ? undefined : { kind, number };
}
