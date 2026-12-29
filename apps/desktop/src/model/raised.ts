/**
 * What is raised to the person on a task: an escalation or a trouble
 * (困りごと). Each has a row of numbers of its own, so the same number names
 * two things and none is named by a number alone: which of the two, and its
 * number, is one reference (`Raised`), spelled here and read here.
 *
 * The person reads a trouble's in their words (`raisedMark`); an agent, the
 * command line, the log and DevHub's own records in the program's
 * (`raisedRef`), which `readRaised` reads back.
 *
 * Pure.
 */

import {
  escalationId,
  troubleId,
  type EscalationId,
  type TroubleId,
  typedNumber,
} from "./orchestrationIds.js";

export type Raised =
  | { readonly kind: "escalation"; readonly id: EscalationId }
  | { readonly kind: "trouble"; readonly id: TroubleId };

export type RaisedKind = Raised["kind"];

/** Number `id` of the row `kind` is. */
export function raised(kind: RaisedKind, id: number): Raised {
  return kind === "escalation"
    ? { kind, id: escalationId(id) }
    : { kind, id: troubleId(id) };
}

const SPELLED: Readonly<Record<RaisedKind, string>> = {
  escalation: "!",
  trouble: "trouble ",
};

export function isRaisedKind(value: unknown): value is RaisedKind {
  return typeof value === "string" && Object.hasOwn(SPELLED, value);
}

/** `!N`, `trouble N`. */
export function raisedRef({ kind, id }: Raised): string {
  return `${SPELLED[kind]}${String(id)}`;
}

/** `!N`: the reference of escalation `id`. */
export const escalationRef = (id: EscalationId): string =>
  raisedRef({ kind: "escalation", id });

/** `!N title`: an escalation in a label, as `taskLabel` names a task. */
export const escalationLabel = (one: {
  readonly id: EscalationId;
  readonly title: string;
}): string => `${escalationRef(one.id)} ${one.title}`;

/** `trouble N`: the reference of trouble `id`. */
export const troubleRef = (id: TroubleId): string =>
  raisedRef({ kind: "trouble", id });

/** The same as the person reads it, on the board and in a notification: `!N`, 「困りごと N」. */
export function raisedMark(one: Raised): string {
  return one.kind === "trouble" ? `困りごと ${String(one.id)}` : raisedRef(one);
}

/** That a pull request's CI failures tell no one, and for how long: `by`, the approval that says so, as its reader writes it. */
export const ciMutedWords = (by: string): string =>
  `CI の失敗は通知しない（${by} で承認、失敗が一度消えるまで）`;

/** What each may be typed as where only it is meant, its own spelling and a bare number among them. */
const TYPED: Readonly<Record<RaisedKind, RegExp>> = {
  escalation: /^(?:!|#|e|E|esc=)?(\d+)$/u,
  trouble: /^(?:trouble )?(\d+)$/u,
};

/**
 * The reference `text` is, as `raisedRef` spells it; with `meant`, as one of
 * those is typed (`#12`, `12`). Undefined: it is none, the other's spelling
 * where one is meant included.
 */
export function readRaised<K extends RaisedKind = RaisedKind>(
  text: string,
  meant?: K,
): Extract<Raised, { kind: K }> | undefined;
export function readRaised(
  text: string,
  meant?: RaisedKind,
): Raised | undefined {
  const typed = text.trim();
  const kind =
    meant ??
    (Object.keys(SPELLED) as RaisedKind[]).find((one) =>
      typed.startsWith(SPELLED[one]),
    );
  if (kind === undefined) return undefined;
  const id = typedNumber(TYPED[kind].exec(typed)?.[1] ?? "");
  return id === undefined ? undefined : raised(kind, id);
}
