/**
 * A condition (`model/condition.ts`) as the tasks file keeps it, its marks as
 * their text (`marksText`) and its subject as its key, and read back: the one
 * place those texts are read.
 */

import { AGENT_PROFILE_KINDS } from "../../agentProfile.js";
import {
  type AskOf,
  type CardIn,
  type Condition,
  type ConditionKind,
  conditionOn,
  type ForbiddenMove,
  isConditionKind,
  isRowKind,
  type MarksOf,
  marksText,
  type SyncTrouble,
  BLOCKED_BY_REFUSED,
  START_FAILED_MARKS,
} from "../../condition.js";
import { entryId, requestId } from "../../conversation.js";
import { isTaskAct } from "../../failedAct.js";
import { type GitHubItemId, isItemState, linkId } from "../../github.js";
import { agentIdWritten, type AgentId } from "../../ids.js";
import { jsonIn } from "../../jsonValue.js";
import { isOneOf } from "../../oneOf.js";
import { isNumbered, taskId, typedNumber } from "../../orchestrationIds.js";
import { readRaised } from "../../raised.js";
import { isRecord } from "../../record.js";
import { isRung } from "../../row.js";
import { readSubject, subjectKey, type SubjectKey } from "../../subject.js";
import { SAME_CHECK_CAUSES, WORDS_UNREAD_CAUSES } from "../../troubleSame.js";
import {
  type Cause,
  isStoodStep,
  LONE_CAUSES,
  type StallMark,
} from "../../wait.js";

/** `one` with its subject and marks as the file keeps them. */
export function conditionJson<C extends Condition>(
  one: C,
): Omit<C, "subject" | "marks"> & {
  readonly subject: SubjectKey;
  readonly marks: string;
} {
  return { ...one, subject: subjectKey(one.subject), marks: marksText(one) };
}

/** What is kept of an escalation or a trouble, its condition as the file keeps it. */
export function raisedOnJson(one: {
  readonly condition?: Condition;
}): Record<string, unknown> {
  return {
    ...one,
    ...(one.condition === undefined
      ? {}
      : { condition: conditionJson(one.condition) }),
  };
}

/** A stored condition; undefined when it does not read. */
export function conditionFrom(value: unknown): Condition | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, marks: text } = value;
  const subject = readSubject(value["subject"]);
  if (
    subject === undefined ||
    typeof kind !== "string" ||
    !isConditionKind(kind) ||
    typeof text !== "string"
  )
    return undefined;
  const marks = marksFrom(kind, text);
  return marks === undefined ? undefined : conditionOn(subject, kind, marks);
}

/** The marks of a condition of `kind` that `text` writes down; undefined: it writes none. */
function marksFrom<K extends ConditionKind>(
  kind: K,
  text: string,
): MarksOf[K] | undefined {
  return (READERS[kind] as Reader<K>)(text);
}

type Reader<K extends ConditionKind> = (text: string) => MarksOf[K] | undefined;

const none = (): null => null;
const whole = (text: string): string => text;
const card = (text: string): GitHubItemId | undefined =>
  text === "" ? undefined : linkId(text);

function numberIn(text: string): number | undefined {
  return /^\d+(?:\.\d+)?$/u.test(text) ? Number(text) : undefined;
}

/** `text` at the first `mark` in it; undefined: it is not there. */
function parted(
  text: string,
  mark: string,
): readonly [before: string, after: string] | undefined {
  const at = text.indexOf(mark);
  return at <= 0
    ? undefined
    : [text.slice(0, at), text.slice(at + mark.length)];
}

function agent(text: string): AgentId | undefined {
  return agentIdWritten(/^agent=(\S+)$/u.exec(text)?.[1]);
}

function ask(text: string): AskOf | undefined {
  const [, who, request] = /^agent=(\S+) request=(.+)$/su.exec(text) ?? [];
  const agentId = agentIdWritten(who);
  return agentId === undefined || request === undefined
    ? undefined
    : { agentId, request: requestId(request) };
}

function cardIn(text: string): CardIn | undefined {
  const [link, state] = parted(text, " ") ?? [];
  return link !== undefined && isItemState(state)
    ? { card: linkId(link), state }
    : undefined;
}

/** The workflow state among the things that held (`["workflow <name>", 1]`). */
function waitUnrecorded(text: string): { readonly state?: string } | undefined {
  const read = jsonIn(text);
  if (!Array.isArray(read)) return undefined;
  const named = (read as unknown[]).flatMap((one) => {
    const name: unknown = Array.isArray(one) ? one[0] : undefined;
    return typeof name === "string" && name.startsWith("workflow ")
      ? [name.slice("workflow ".length)]
      : [];
  })[0];
  return named === undefined ? {} : { state: named };
}

function workflowUnmatched(text: string): ForbiddenMove | null | undefined {
  const read = jsonIn(text);
  if (!Array.isArray(read)) return undefined;
  const [what, from, breach, state, placement, issue] = read as unknown[];
  if (what !== "guard") return null;
  const lane = isRecord(placement) ? placement["lane"] : undefined;
  const assignees = isRecord(placement) ? placement["assignees"] : undefined;
  return typeof from === "string" &&
    (breach === "enter" || breach === "leave") &&
    typeof state === "string" &&
    (lane === null || typeof lane === "string") &&
    Array.isArray(assignees) &&
    assignees.every((one) => typeof one === "string") &&
    (issue === null || typeof issue === "string")
    ? { from, breach, state, placement: { lane, assignees }, issue }
    : undefined;
}

function sharedIssue(text: string): MarksOf["shared_issue"] | undefined {
  const [issue = "", ...ids] = text.split(" ");
  const tasks = ids.map(Number);
  return issue !== "" && tasks.every(isNumbered)
    ? { issue: linkId(issue), tasks: tasks.map(taskId) }
    : undefined;
}

function syncTrouble(text: string): SyncTrouble {
  if (text === BLOCKED_BY_REFUSED) return { kind: "refused" };
  const [, blocker, task] =
    /^untracked blocker (\S+) %(\d+)$/u.exec(text) ?? [];
  const before = task === undefined ? undefined : typedNumber(task);
  return blocker === undefined || before === undefined
    ? { kind: "cycle", line: text }
    : { kind: "untracked", blocker: linkId(blocker), before: taskId(before) };
}

function usageLimit(text: string): MarksOf["usage_limit"] | undefined {
  const [, who, cli, entry] =
    /^agent=(\S+) cli=(\S+) entry=(.*)$/su.exec(text) ?? [];
  const agentId = agentIdWritten(who);
  return agentId === undefined ||
    !isOneOf(AGENT_PROFILE_KINDS, cli) ||
    entry === undefined
    ? undefined
    : { agentId, cli, entry: entryId(entry) };
}

function emitted(text: string): MarksOf["emitted"] | undefined {
  const [type, said] = parted(text, " ") ?? [];
  return type?.startsWith("custom.") === true && said !== undefined
    ? { type: type as `custom.${string}`, text: said }
    : undefined;
}

function ciFailing(text: string): MarksOf["ci_failing"] | undefined {
  const [link, head] = parted(text, "@") ?? [text, "?"];
  if (link === "") return undefined;
  return { card: linkId(link), ...(head === "?" ? {} : { head }) };
}

function mention(text: string): MarksOf["mention"] | undefined {
  const [link, at] = parted(text, "@") ?? [];
  return link === undefined || at === undefined
    ? undefined
    : { card: linkId(link), at };
}

function closedUnder(
  text: string,
): MarksOf["pr_under_closed_issue"] | undefined {
  const [pull, issue] = parted(text, " ") ?? [];
  return pull === undefined || issue === undefined
    ? undefined
    : { card: linkId(pull), issue: linkId(issue) };
}

function cardsClosed(text: string): readonly CardIn[] | undefined {
  const read = text.split(",").map(cardIn);
  return read.every((one) => one !== undefined) ? read : undefined;
}

function browserAsk(text: string): MarksOf["browser_handover"] | undefined {
  const [, who, since] = /^agent=(\S+) since=(\d+)$/u.exec(text) ?? [];
  const agentId = agentIdWritten(who);
  return agentId === undefined ? undefined : { agentId, since: Number(since) };
}

function credentialQuestion(
  text: string,
): MarksOf["credential_question"] | undefined {
  const [, who, question, since] =
    /^agent=(\S+) question=(\S+) since=(\d+)$/u.exec(text) ?? [];
  const agentId = agentIdWritten(who);
  return agentId === undefined || question === undefined
    ? undefined
    : { agentId, question, since: Number(since) };
}

function stall(text: string): StallMark | undefined {
  const [what, first, second, third] = text.split(" ");
  if (what === "failed")
    return isTaskAct(first) ? { kind: "failed", act: first } : undefined;
  if (what !== "stood" || second === undefined) return undefined;
  if (first === "tell")
    return isRowKind(second) && isRung(third)
      ? { kind: "tell", event: second, rung: third }
      : undefined;
  return isStoodStep(second) ? { kind: "stood", step: second } : undefined;
}

function cause(text: string): Cause | undefined {
  if (isOneOf(LONE_CAUSES, text)) return { kind: text };
  const key = /^card (.+)$/u.exec(text)?.[1];
  return key === undefined ? undefined : { kind: "card", key: linkId(key) };
}

const READERS: { readonly [K in ConditionKind]: Reader<K> } = {
  start_member: none,
  no_progress: whole,
  start_failed: (text) =>
    isOneOf(START_FAILED_MARKS, text) ? text : undefined,
  wait_unrecorded: waitUnrecorded,
  workflow_unmatched: workflowUnmatched,
  cleanup_leftovers: whole,
  gate_overdue: numberIn,
  direct_talk: numberIn,
  report_withdrawn: numberIn,
  card_held: numberIn,
  screening: (text) => readRaised(text, "escalation")?.id,
  question: (text) =>
    text.startsWith("member_question ")
      ? ask(text.slice("member_question ".length))
      : undefined,
  untracked_issue: none,
  shared_issue: sharedIssue,
  dependency_sync: syncTrouble,
  illegal_wait: whole,
  usage_limit: usageLimit,
  agent_untasked: none,
  gate_check: (text) =>
    text.startsWith("slot ") ? numberIn(text.slice("slot ".length)) : undefined,
  gate_removed: whole,
  links_changed: whole,
  workflow_reset: whole,
  emitted,
  ci_failing: ciFailing,
  review_comments: card,
  pr_under_closed_issue: closedUnder,
  comment: card,
  conflict: card,
  mention,
  pr_closed: cardIn,
  issue_closed: card,
  review_approved: card,
  changes_requested: card,
  cards_closed: cardsClosed,
  permission: ask,
  question_untasked: (text) => (text === "" ? undefined : requestId(text)),
  member_stopped: agent,
  browser_handover: browserAsk,
  credential_question: credentialQuestion,
  words_untaken: agent,
  interrupt_failed: agent,
  wait_again: agent,
  leader_wait: agent,
  task_stalled: (text) => stall(text) ?? cause(text),
  shared_cause: cause,
  unseen_words: (text) =>
    isOneOf(WORDS_UNREAD_CAUSES, text) ? text : undefined,
  trouble_same: (text) => (isOneOf(SAME_CHECK_CAUSES, text) ? text : undefined),
};
