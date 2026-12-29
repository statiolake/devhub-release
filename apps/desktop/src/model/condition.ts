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

import type { AgentProfileKind } from "./agentProfile.js";
import type { GitHubItemId, ItemState } from "./github.js";
import { isOneOf } from "./oneOf.js";
import type { EntryId, RequestId } from "./conversation.js";
import type { AgentId } from "./ids.js";
import {
  taskMark,
  type EscalationId,
  type TaskId,
} from "./orchestrationIds.js";
import type { WorkflowBreach, WorkflowPlacement } from "./projectWorkflow.js";
import { escalationRef } from "./raised.js";
import { taskSubject, sameSubject, type Subject } from "./subject.js";
import type { SameCheckCause, WordsUnreadCause } from "./troubleSame.js";
import type { Cause, StallMark } from "./wait.js";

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
  "shared_issue",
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
   * or a next step that stood its whole bound (`Due.overdue`).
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

/** An agent's open request to its CLI: what a prompt or a question is told by. */
export interface AskOf {
  readonly agentId: AgentId;
  readonly request: RequestId;
}

/** Whether both are the one request of the one agent: another it makes later is not. */
export function sameAsk(one: AskOf, other: AskOf): boolean {
  return one.agentId === other.agentId && one.request === other.request;
}

/** A member's stop at its CLI's usage limit (`usage_limit`). */
export interface UsageLimitRef {
  /** The agent that stopped. */
  readonly agentId: AgentId;
  /** The CLI at its limit. */
  readonly cli: AgentProfileKind;
  /** The stop: its turn end in the agent's conversation. */
  readonly entry: EntryId;
}

/**
 * An agent's ask for the person in its browser, and when it asked: each ask
 * its own condition, so a new one is raised afresh and a decline reaches only
 * the ask it was raised on.
 */
export interface BrowserAskRef {
  readonly agentId: AgentId;
  readonly since: number;
}

/**
 * Which question about a secret, of which agent. The time is part of it
 * because questions are numbered afresh each time DevHub starts and an
 * escalation outlives that: a refusal must never reach a later question of
 * the same number.
 */
export interface CredentialQuestionRef extends BrowserAskRef {
  readonly question: string;
}

/** A card and the state it is in. */
export interface CardIn {
  readonly card: GitHubItemId;
  readonly state: ItemState;
}

/** A move of a task's Issue that a guard of its workflow forbids. */
export interface ForbiddenMove {
  /** The state it was read in legitimately last. */
  readonly from: string;
  readonly breach: WorkflowBreach["kind"];
  /** The state whose approval it lacks. */
  readonly state: string;
  readonly placement: WorkflowPlacement;
  /** Whether the Issue is open, as GitHub says it; `null`: it does not. */
  readonly issue: string | null;
}

/** A thing the sync of GitHub's "blocked by" could not take in. */
export type SyncTrouble =
  /** GitHub does not give the field. */
  | { readonly kind: "refused" }
  /** Issue `blocker`, which no task tracks, blocks task `before`. */
  | {
      readonly kind: "untracked";
      readonly blocker: GitHubItemId;
      readonly before: TaskId;
    }
  /** A pair that would close a cycle in the plan; `line` says which. */
  | { readonly kind: "cycle"; readonly line: string };

/** What a script says to the main leader (`orchestrator emit`). */
export interface EmittedLine {
  readonly type: `custom.${string}`;
  readonly text: string;
}

export const START_FAILED_MARKS = ["failing", "beside a member"] as const;

/**
 * What tells a condition from another of its kind on its subject, by kind:
 * other marks are another condition. `null`: its kind on its subject is all.
 * A digest says whether something changed, without it.
 */
export interface MarksOf {
  readonly start_member: null;
  /** The digest of what moving the task changes. */
  readonly no_progress: string;
  /** `beside a member`: an open agent held the task as the start failed. */
  readonly start_failed: (typeof START_FAILED_MARKS)[number];
  /** The workflow state it waits in; absent: it is in none. */
  readonly wait_unrecorded: { readonly state?: string };
  /** `null`: it is in no state of its workflow. */
  readonly workflow_unmatched: ForbiddenMove | null;
  /** The digest of what was decided and what is left. */
  readonly cleanup_leftovers: string;
  /** When it was expected. */
  readonly gate_overdue: number;
  /** When it happened. */
  readonly direct_talk: number;
  readonly report_withdrawn: number;
  readonly card_held: number;
  /** The escalation to be screened. */
  readonly screening: EscalationId;
  readonly question: AskOf;
  readonly untracked_issue: null;
  readonly shared_issue: {
    readonly issue: GitHubItemId;
    readonly tasks: readonly TaskId[];
  };
  readonly dependency_sync: SyncTrouble;
  /** The digest of the agent's last words and calls. */
  readonly illegal_wait: string;
  readonly usage_limit: UsageLimitRef;
  readonly agent_untasked: null;
  /** Which of its checks is due, counted since it first was. */
  readonly gate_check: number;
  /** One-offs of DevHub's own: their words, so the same said twice is one. */
  readonly gate_removed: string;
  readonly links_changed: string;
  readonly workflow_reset: string;
  readonly emitted: EmittedLine;
  /** The pull request and the commit its checks failed on; absent: not known. */
  readonly ci_failing: { readonly card: GitHubItemId; readonly head?: string };
  readonly review_comments: GitHubItemId;
  /** The open pull request, and the closed Issue it is under. */
  readonly pr_under_closed_issue: {
    readonly card: GitHubItemId;
    readonly issue: GitHubItemId;
  };
  readonly comment: GitHubItemId;
  readonly conflict: GitHubItemId;
  /** The card, and its notification's time as GitHub says it. */
  readonly mention: { readonly card: GitHubItemId; readonly at: string };
  readonly pr_closed: CardIn;
  readonly issue_closed: GitHubItemId;
  readonly review_approved: GitHubItemId;
  readonly changes_requested: GitHubItemId;
  /** Every card, in whatever order. */
  readonly cards_closed: readonly CardIn[];
  readonly permission: AskOf;
  readonly question_untasked: RequestId;
  /** The agent. */
  readonly member_stopped: AgentId;
  readonly browser_handover: BrowserAskRef;
  readonly credential_question: CredentialQuestionRef;
  /** The agent. */
  readonly words_untaken: AgentId;
  readonly interrupt_failed: AgentId;
  readonly wait_again: AgentId;
  readonly leader_wait: AgentId;
  readonly task_stalled: StallMark | Cause;
  readonly shared_cause: Cause;
  readonly unseen_words: WordsUnreadCause;
  readonly trouble_same: SameCheckCause;
}

/** The kinds about one agent as a whole. */
export type AgentMarkedKind =
  | "member_stopped"
  | "words_untaken"
  | "interrupt_failed"
  | "wait_again"
  | "leader_wait";

/** A condition, of kind `K`. */
export type Condition<K extends ConditionKind = ConditionKind> = {
  readonly [Kind in K]: Marked<Kind> & {
    /** What it is about. */
    readonly subject: Subject;
  };
}[K];

/** A condition's kind with its marks: what it is, whatever it is about. */
export type Marked<K extends ConditionKind = ConditionKind> = {
  readonly [Kind in K]: {
    readonly kind: Kind;
    /** What tells it from another of its kind on its subject. */
    readonly marks: MarksOf[Kind];
  };
}[K];

/** The condition of `kind` with `marks` about `subject`. */
export function conditionOn<K extends ConditionKind>(
  subject: Subject,
  kind: K,
  marks: MarksOf[K],
): Condition<K> {
  // One object of the union: its kind and its marks are of one `K`.
  return { subject, kind, marks } as Condition<K>;
}

/** What `one` is a record of, without what else is recorded with it. */
export function conditionAlone<K extends ConditionKind>(
  one: Condition<K>,
): Condition<K> {
  const { subject, kind, marks } = one as Condition;
  return { subject, kind, marks } as Condition<K>;
}

export function isRowKind(value: string): value is RowKind {
  return isOneOf(ROW_KINDS, value);
}

export function isConditionKind(value: string): value is ConditionKind {
  return isOneOf(CONDITION_KINDS, value);
}

/** The mark of blockedBy refused, which its reader looks for. */
export const BLOCKED_BY_REFUSED = "blockedBy refused";

/**
 * The marks of `one` as text: what the log, a line to an agent and the tasks
 * file say of them (the file's is read back in `tasksStorage/current/condition.ts`
 * alone), and what two marks are compared by.
 */
export function marksText(one: Marked): string {
  switch (one.kind) {
    case "start_member":
      return "none";
    case "untracked_issue":
      return "";
    case "agent_untasked":
      return "untasked";
    case "wait_unrecorded":
      return JSON.stringify([
        [one.kind, 1],
        ...(one.marks.state === undefined
          ? []
          : [[`workflow ${one.marks.state}`, 1]]),
      ]);
    case "workflow_unmatched": {
      if (one.marks === null) return JSON.stringify([[one.kind, 1]]);
      const { from, breach, state, placement, issue } = one.marks;
      const { lane, assignees } = placement;
      return JSON.stringify([
        "guard",
        from,
        breach,
        state,
        { lane, assignees },
        issue,
      ]);
    }
    case "gate_overdue":
    case "direct_talk":
    case "report_withdrawn":
    case "card_held":
      return String(one.marks);
    case "gate_check":
      return `slot ${String(one.marks)}`;
    case "screening":
      return escalationRef(one.marks);
    case "question":
      return `member_question ${askText(one.marks)}`;
    case "permission":
      return askText(one.marks);
    case "shared_issue":
      return [one.marks.issue, ...one.marks.tasks.map(String)].join(" ");
    case "dependency_sync":
      switch (one.marks.kind) {
        case "refused":
          return BLOCKED_BY_REFUSED;
        case "untracked":
          return `untracked blocker ${one.marks.blocker} ${taskMark(one.marks.before)}`;
        case "cycle":
          return one.marks.line;
      }
    // eslint-disable-next-line no-fallthrough -- every sync trouble returned above
    case "usage_limit":
      return `${agentText(one.marks.agentId)} cli=${one.marks.cli} entry=${one.marks.entry}`;
    case "emitted":
      return `${one.marks.type} ${one.marks.text}`;
    case "ci_failing":
      return `${one.marks.card}@${one.marks.head ?? "?"}`;
    case "mention":
      return `${one.marks.card}@${one.marks.at}`;
    case "pr_under_closed_issue":
      return `${one.marks.card} ${one.marks.issue}`;
    case "pr_closed":
      return cardInText(one.marks);
    case "cards_closed":
      return one.marks.map(cardInText).sort().join(",");
    case "member_stopped":
    case "words_untaken":
    case "interrupt_failed":
    case "wait_again":
    case "leader_wait":
      return agentText(one.marks);
    case "browser_handover":
      return `${agentText(one.marks.agentId)} since=${String(one.marks.since)}`;
    case "credential_question":
      return `${agentText(one.marks.agentId)} question=${one.marks.question} since=${String(one.marks.since)}`;
    case "task_stalled":
    case "shared_cause":
      return waitText(one.marks);
    default:
      return one.marks;
  }
}

const agentText = (id: AgentId): string => `agent=${id}`;

const askText = ({ agentId, request }: AskOf): string =>
  `${agentText(agentId)} request=${request}`;

const cardInText = ({ card, state }: CardIn): string => `${card} ${state}`;

/** What a wait is told from another by, as text. */
export function waitText(mark: StallMark | Cause): string {
  switch (mark.kind) {
    case "no_leader":
    case "no_profile":
    case "github":
      return mark.kind;
    case "card":
      return `card ${mark.key}`;
    case "failed":
      return `failed ${mark.act}`;
    case "tell":
      return `stood tell ${mark.event} ${mark.rung}`;
    case "stood":
      return `stood wait ${mark.step}`;
  }
}

/** What a condition is, whatever it is about: its kind, with its marks where it has any. */
export function conditionSaid(one: Marked): string {
  const marks = marksText(one);
  return marks === "" ? one.kind : `${one.kind} ${marks}`;
}

/** The same condition: one subject, kind and marks. */
export function sameCondition(
  a: Condition | undefined,
  b: Condition | undefined,
): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    sameSubject(a.subject, b.subject) &&
    a.kind === b.kind &&
    marksText(a) === marksText(b)
  );
}

/** Whether `one` is among `conditions`. */
export function isAmong(
  conditions: readonly Condition[],
  one: Condition,
): boolean {
  return conditions.some((each) => sameCondition(each, one));
}

/** The agent `one`'s marks name; undefined: they name none. */
export function agentMarked(one: Marked): AgentId | undefined {
  switch (one.kind) {
    case "member_stopped":
    case "words_untaken":
    case "interrupt_failed":
    case "wait_again":
    case "leader_wait":
      return one.marks;
    case "question":
    case "permission":
    case "usage_limit":
    case "browser_handover":
    case "credential_question":
      return one.marks.agentId;
    default:
      return undefined;
  }
}

/** Whether `one` is of card `card`, whatever else tells it apart. */
export function isOfCard(one: Marked, card: GitHubItemId): boolean {
  switch (one.kind) {
    case "review_comments":
    case "comment":
    case "conflict":
    case "issue_closed":
    case "review_approved":
    case "changes_requested":
      return one.marks === card;
    case "ci_failing":
    case "mention":
    case "pr_under_closed_issue":
    case "pr_closed":
      return one.marks.card === card;
    case "cards_closed":
      return one.marks.some((each) => each.card === card);
    default:
      return false;
  }
}

/** `kind` of task `taskId`. */
export function taskCondition<Kind extends ConditionKind>(
  kind: Kind,
  taskId: TaskId,
  marks: MarksOf[Kind],
): Condition<Kind> {
  return conditionOn(taskSubject(taskId), kind, marks);
}

/** `kind` of task `taskId`'s member `agentId`. */
export function memberCondition<Kind extends AgentMarkedKind>(
  kind: Kind,
  taskId: TaskId,
  agentId: AgentId,
): Condition<Kind> {
  return taskCondition<Kind>(kind, taskId, agentId as MarksOf[Kind]);
}

/** `kind` of agent `agentId` itself, whatever task it is on. */
export function agentCondition<Kind extends ConditionKind>(
  kind: Kind,
  agentId: AgentId,
  marks: MarksOf[Kind],
): Condition<Kind> {
  return conditionOn({ kind: "agent", id: agentId }, kind, marks);
}

/** The question a `credential_question` escalation was raised on; undefined of any other. */
export function credentialQuestionOf(escalation: {
  readonly condition?: Condition | undefined;
}): CredentialQuestionRef | undefined {
  const { condition } = escalation;
  return condition?.kind === "credential_question"
    ? condition.marks
    : undefined;
}
