/**
 * What DevHub reads true or false of the work each pass (`docs/orchestrator.md`,
 * "The ledger"): a subject, a kind and its marks. One value stands for it
 * wherever it goes: the ledger's row that tells it up the ladder
 * (`model/row.ts`), the escalation that asks the person about it
 * (`Escalation.condition`), the trouble that reports it (`Trouble.condition`).
 *
 * `CONDITION_KINDS` is every kind there is. How a kind is told is its row in
 * `ROW_RULES`, for those of the ledger; how one is read, and how what it
 * finds is raised, is its row in the table of
 * `main/orchestrator/conditions.ts`.
 *
 * Pure.
 */

import { isOneOf } from "./oneOf.js";
import type { RequestId } from "./conversation.js";
import { agentIdWritten, type AgentId } from "./ids.js";
import type { TaskId } from "./orchestrationIds.js";
import { subjectKey, taskSubject } from "./subject.js";

/** The kinds of the ledger: a row each while it holds, told as its rule says (`ROW_RULES`). */
export const ROW_KINDS = [
  "start_member",
  "no_progress",
  "start_failed",
  "wait_unrecorded",
  "workflow_unmatched",
  "cleanup_leftovers",
  "gate_overdue",
  "direct_talk",
  "report_withdrawn",
  "card_held",
  "screening",
  "question",
  "untracked_issue",
  "dependency_sync",
  "illegal_wait",
  "usage_limit",
  "agent_untasked",
  "gate_check",
  "gate_removed",
  "links_changed",
  "workflow_reset",
  "emitted",
  "ci_failing",
  "review_comments",
  "pr_under_closed_issue",
  "comment",
  "conflict",
  "mention",
  "pr_closed",
  "issue_closed",
  "review_approved",
  "changes_requested",
  "cards_closed",
] as const;

/** The kinds put before the person at once: an escalation or a trouble, no row. */
const PERSON_KINDS = [
  /** A member's CLI asks for a permission. */
  "permission",
  /** An agent on no task asks a question. */
  "question_untasked",
  /** A member stands stopped by a failure. */
  "member_stopped",
  /** A member asks the person to act in its browser. */
  "browser_handover",
  /** DevHub asks the person about a secret for a member. */
  "credential_question",
  /** A member's CLI takes nothing DevHub writes to it. */
  "words_untaken",
  /** A member's turn could not be interrupted for the person's words, and runs on. */
  "interrupt_failed",
  /** A member waits again as it was told not to. */
  "wait_again",
  /** A leader's session runs on what DevHub stopped. */
  "leader_wait",
  /**
   * A task cannot go on without the person: an act for it that keeps failing,
   * or a next step that stood its whole bound (`Due.overdue`, `waitMarks`
   * its marks).
   */
  "task_stalled",
  /** A cause several tasks stand still on, its marks the cause (`causeCondition`). */
  "shared_cause",
  /** A leader's last words could not be checked for the person: its marks why. */
  "unseen_words",
  /** An agent's report could not be checked against the open ones: its marks why. */
  "trouble_same",
] as const;

/** Every kind, in the order a pass raises them: what stops a member before what it merely asks. */
export const CONDITION_KINDS = [...ROW_KINDS, ...PERSON_KINDS] as const;

export type RowKind = (typeof ROW_KINDS)[number];

/** What needs the leader's action outside any task's own events: an agent on no task, the gates due a check. */
export type NeedsActionKind = Extract<RowKind, "agent_untasked" | "gate_check">;
export type ConditionKind = (typeof CONDITION_KINDS)[number];

export interface Condition {
  /** What it is about (`subjectKey`). */
  readonly subject: string;
  readonly kind: ConditionKind;
  /** What tells it from another of its kind on its subject: other marks are another condition. */
  readonly marks: string;
}

export function isRowKind(value: string): value is RowKind {
  return isOneOf(ROW_KINDS, value);
}

export function isConditionKind(value: string): value is ConditionKind {
  return isOneOf(CONDITION_KINDS, value);
}

/** What a condition is, whatever it is about: its kind, with its marks where it has any. */
export function conditionSaid({
  kind,
  marks,
}: Pick<Condition, "kind" | "marks">): string {
  return marks === "" ? kind : `${kind} ${marks}`;
}

/** The same condition: one subject, kind and marks. */
export function sameCondition(
  a: Condition | undefined,
  b: Condition | undefined,
): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.subject === b.subject &&
    a.kind === b.kind &&
    a.marks === b.marks
  );
}

/** Whether `one` is among `conditions`. */
export function isAmong(
  conditions: readonly Condition[],
  one: Condition,
): boolean {
  return conditions.some((each) => sameCondition(each, one));
}

/** The marks of what is so of agent `agentId` as a whole. */
export function agentMarks(agentId: AgentId): string {
  return `agent=${agentId}`;
}

/** The agent `marks` name first; undefined: they name none. */
export function agentOfMarks(marks: string): AgentId | undefined {
  return agentIdWritten(/(?:^|\s)agent=(\S+)/u.exec(marks)?.[1]);
}

/** `kind` of task `taskId`. */
export function taskCondition<Kind extends ConditionKind>(
  kind: Kind,
  taskId: TaskId,
  marks: string,
): Condition & { readonly kind: Kind } {
  return { subject: taskSubject(taskId), kind, marks };
}

/**
 * The marks of what is so of card `card` (its key), read back by
 * `marksOfCard`: the card alone, or with what tells one such from the next —
 * the moment it was seen at (`at`: a head, a notification's time), or what is
 * said of it (`with`: how it closed, the Issue it is under).
 */
export function cardMarks(
  card: string,
  tells?: { readonly at: string } | { readonly with: string },
): string {
  if (tells === undefined) return card;
  return "at" in tells ? `${card}@${tells.at}` : `${card} ${tells.with}`;
}

/** Whether `marks` (`cardMarks`) are of card `card`, whatever tells them apart. */
export function marksOfCard(marks: string, card: string): boolean {
  return (
    marks === card ||
    marks.startsWith(cardMarks(card, { at: "" })) ||
    marks.startsWith(cardMarks(card, { with: "" }))
  );
}

/** `kind` of task `taskId`'s member `agentId`. */
export function memberCondition(
  kind: ConditionKind,
  taskId: TaskId,
  agentId: AgentId,
): Condition {
  return taskCondition(kind, taskId, agentMarks(agentId));
}

/** `kind` of agent `agentId` itself, whatever task it is on. */
export function agentCondition<Kind extends ConditionKind>(
  kind: Kind,
  agentId: AgentId,
  marks: string,
): Condition & { readonly kind: Kind } {
  return { subject: subjectKey({ kind: "agent", id: agentId }), kind, marks };
}

/**
 * The marks of a permission prompt (`permission`): one per prompt — what
 * `agent answer` checks the person answered before the leader passes their
 * answer to the CLI.
 */
export function permissionMarks(
  agentId: AgentId,
  request: RequestId | "",
): string {
  return `${agentMarks(agentId)} request=${request}`;
}

/** A member's stop at its CLI's usage limit, as its marks name it (`usage_limit`). */
export interface UsageLimitRef {
  /** The agent that stopped. */
  readonly agentId: AgentId;
  /** The CLI at its limit (`claude`, `codex`). */
  readonly cli: string;
  /** The stop: its turn end in the agent's conversation. */
  readonly entry: string;
}

/** The marks of a stop at a usage limit: one per stop. */
export function usageLimitMarks(ref: UsageLimitRef): string {
  return `${agentMarks(ref.agentId)} cli=${ref.cli} entry=${ref.entry}`;
}

/** The stop a `usage_limit`'s marks name. */
export function readUsageLimitMarks(marks: string): UsageLimitRef | undefined {
  const [, agent, cli, entry] =
    /^agent=(\S+) cli=(\S+) entry=(.*)$/su.exec(marks) ?? [];
  const agentId = agentIdWritten(agent);
  return agentId === undefined || cli === undefined || entry === undefined
    ? undefined
    : { agentId, cli, entry };
}

/** The marks of a member's question (`question`): one per question. */
export function questionMarks(
  agentId: AgentId,
  request: RequestId | "",
): string {
  return `member_question ${agentMarks(agentId)} request=${request}`;
}

/** The condition of a member's question. */
export function questionCondition(
  taskId: TaskId,
  agentId: AgentId,
  request: RequestId,
) {
  return taskCondition("question", taskId, questionMarks(agentId, request));
}

/**
 * A `browser_handover`'s marks: the agent and when it asked — each ask its
 * own condition, so a new ask is raised afresh and a decline reaches only
 * the ask it was raised on.
 */
export function browserHandoverMarks(agentId: AgentId, since: number): string {
  return `${agentMarks(agentId)} since=${String(since)}`;
}

/** The agent and the ask's time a `browser_handover`'s marks name. */
export function readBrowserHandoverMarks(
  marks: string,
): { readonly agentId: AgentId; readonly since: number } | undefined {
  const match = /^agent=(\S+) since=(\d+)$/u.exec(marks);
  const agentId = agentIdWritten(match?.[1]);
  if (match === null || agentId === undefined) return undefined;
  return { agentId, since: Number(match[2]) };
}

/** Which question about a secret, of which agent. */
export interface CredentialQuestionRef {
  readonly agentId: AgentId;
  readonly question: string;
  readonly since: number;
}

/**
 * A `credential_question`'s marks: the agent, the question and when it was
 * asked. The time is part of it because questions are numbered afresh each
 * time DevHub starts and an escalation outlives that: a refusal must never
 * reach a later question of the same number.
 */
export function credentialQuestionMarks(ref: CredentialQuestionRef): string {
  return `${agentMarks(ref.agentId)} question=${ref.question} since=${String(ref.since)}`;
}

/** The question a `credential_question`'s marks name. */
export function readCredentialQuestionMarks(
  marks: string,
): CredentialQuestionRef | undefined {
  const match = /^agent=(\S+) question=(\S+) since=(\d+)$/u.exec(marks);
  const agentId = agentIdWritten(match?.[1]);
  if (match === null || agentId === undefined) return undefined;
  return {
    agentId,
    question: match[2]!,
    since: Number(match[3]),
  };
}

/** The question a `credential_question` escalation was raised on; undefined of any other. */
export function credentialQuestionOf(escalation: {
  readonly kind: string;
  readonly condition?: { readonly marks: string } | undefined;
}): CredentialQuestionRef | undefined {
  return escalation.kind !== "credential_question" ||
    escalation.condition === undefined
    ? undefined
    : readCredentialQuestionMarks(escalation.condition.marks);
}
