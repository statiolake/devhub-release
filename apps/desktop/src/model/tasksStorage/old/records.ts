/**
 * The records of a tasks file no version number tells apart, each turned
 * from what an older DevHub wrote into today's form: the last step before
 * the strict reader (`todaysForm`), whatever version the file was, and the
 * one a record kept in the archive takes (`../archive.ts`). What is left
 * out, a condition of a kind DevHub reads no more, is a line of `said`;
 * nothing else is lost by any of it.
 */

import { entryId } from "../../conversation.js";
import { conditionJson, conditionFrom } from "../current/condition.js";
import { DEVHUB_SUBJECT, subjectKey } from "../../subject.js";
import { isOneOf } from "../../oneOf.js";
import { AGENT_PROFILE_KINDS } from "../../agentProfile.js";
import { isRecord, listIn } from "../../record.js";
import { agentIdWritten } from "../../ids.js";
import { readRaised } from "../../raised.js";
import { memberCondition, marksText } from "../../condition.js";
import { isNumbered, taskId as numberOfTask } from "../../orchestrationIds.js";
import {
  type EscalationKind,
  isEscalationKind,
} from "../../escalationKinds.js";
import { reasonOf } from "../../failure.js";
import { OUTSIDE_RAISER } from "../../screening.js";
import { startFailedText, usageLimitText } from "../../row.js";
import { taskSubject } from "../../subject.js";
import { eachOf, type Stored } from "./values.js";

/**
 * `value`, a tasks file of today's version, with each record in today's form:
 * what of it was left out is added to `said`.
 */
export function todaysForm(value: Stored, said: string[]): Stored {
  const escalations = listIn(value["escalations"]);
  // The rows of a task's first: they give its usage limit's escalation the
  // marks its condition is read by.
  return (
    [
      ["tasks", (task: Stored) => taskToday(task, escalations)],
      ["escalations", (one: Stored) => escalationToday(one, said)],
      ["troubles", (one: Stored) => troubleToday(one, memberIds(value), said)],
    ] as const
  ).reduce(
    (file, [key, today]) => eachOf(file, key, today),
    withRowsOfTasks(value),
  );
}

/**
 * `file` with what a task once held of its own as the ledger's rows: a start
 * that failed (`startFailure`) and the wait on a usage limit's reset
 * (`usageWait`), whose `usage_limit` escalation is marked by the stop too.
 */
function withRowsOfTasks(file: Stored): Stored {
  const rows: Stored[] = [];
  const limits = new Map<string, string>();
  const tasks = eachOf(
    file,
    "tasks",
    ({ startFailure, usageWait, ...task }) => {
      const id = task["id"];
      if (!isNumbered(id)) return task;
      const subject = subjectKey(taskSubject(numberOfTask(id)));
      if (isRecord(startFailure)) {
        const { reason } = withReason(startFailure);
        const { verb, at, count } = startFailure;
        if (isRecord(reason) && typeof verb === "string")
          rows.push({
            subject,
            kind: "start_failed",
            marks: "failing",
            at,
            ...startFailedText(verb, typeof count === "number" ? count : 1, {
              message: String(reason["message"]),
              shown: String(reason["shown"]),
            }),
          });
      }
      if (isRecord(usageWait)) {
        const { cli, entry, since, resetsAt } = usageWait;
        const agentId = agentIdWritten(usageWait["agentId"]);
        if (agentId === undefined || !isOneOf(AGENT_PROFILE_KINDS, cli))
          return task;
        const marks = marksText({
          kind: "usage_limit",
          marks: { agentId, cli, entry: entryId(String(entry)) },
        });
        limits.set(subject, marks);
        rows.push({
          subject,
          kind: "usage_limit",
          marks,
          text: usageLimitText(cli),
          at: since,
          ...(resetsAt === undefined ? {} : { until: resetsAt }),
        });
      }
      return task;
    },
  );
  const marked = eachOf(tasks, "escalations", (one) => {
    const { condition } = one;
    if (!isRecord(condition) || condition["kind"] !== "usage_limit") return one;
    const marks = limits.get(String(condition["subject"]));
    return marks?.startsWith(`${String(condition["marks"])} `) === true
      ? { ...one, condition: { ...condition, marks } }
      : one;
  });
  const { standings } = marked;
  if (standings !== undefined && !Array.isArray(standings)) return marked;
  const isStart = (one: unknown): one is Stored =>
    isRecord(one) && one["kind"] === "start_failed";
  // The row a rule wrote off `startFailure` has no count: its rungs are kept
  // while the failure stands, and it is over with it.
  const kept = listIn(standings).flatMap((one) => {
    if (!isStart(one) || one["count"] !== undefined) return [one];
    const now = rows.findIndex(
      (row) => isStart(row) && row["subject"] === one["subject"],
    );
    return now < 0
      ? []
      : rows.splice(now, 1).map((row) => ({ ...one, ...row, at: one["at"] }));
  });
  const all = [...kept, ...rows];
  return all.length === 0 && standings === undefined
    ? marked
    : { ...marked, standings: all };
}

/**
 * `one` with its reason as both readers' (`Reason`): kept as a single text
 * before there were two, it is whoever asked's, and the person's line is
 * made of it as of any other text of a program's.
 */
function withReason(one: Stored): Stored {
  const { reason } = one;
  return typeof reason === "string"
    ? { ...one, reason: reasonOf(reason) }
    : one;
}

/**
 * A task: its failed acts' reason (`withReason`, once `why`); what muted an
 * event (`SuppressedEvent.by`: `raisedToday`; a trouble did, by the
 * 「既知: 通知しない」 it had); what its cleanup is held at, once a sentence each
 * (`leftoverToday`); and an answer kept for the leader with no piece of the words,
 * given them (`wordsOf`).
 */
export function taskToday(
  task: Stored,
  escalations: readonly unknown[],
): Stored {
  const reasoned = eachOf(task, "failedActs", ({ why, ...act }) =>
    withReason(why === undefined ? act : { reason: why, ...act }),
  );
  const muted = eachOf(
    reasoned,
    "suppressed",
    ({ escalation, trouble, by, ...mute }) => ({
      ...mute,
      by: raisedToday(by, { escalation, trouble }),
    }),
  );
  const { cleanupHold: hold } = muted;
  const held = isRecord(hold)
    ? {
        ...muted,
        cleanupHold: {
          ...hold,
          leftovers: listIn(hold["leftovers"]).map(leftoverToday),
        },
      }
    : muted;
  return eachOf(held, "escalationAnswers", (answer) => {
    if (!Array.isArray(answer["answers"]) || answer["answers"].length > 0)
      return answer;
    const answered = escalations.find(
      (one) => isRecord(one) && one["id"] === answer["escalation"],
    );
    return { ...answer, answers: [wordsOf(answered)] };
  });
}

/** A leftover (`Leftover`): once the sentence `<worktree>: <what is left>`. */
function leftoverToday(stored: unknown): unknown {
  if (typeof stored !== "string") return stored;
  const end = stored.indexOf(": ");
  if (end < 0) return stored;
  return { root: stored.slice(0, end), reason: stored.slice(end + 2) };
}

/**
 * A reference to an escalation or a trouble (`Raised`): once the number under
 * the name of which it was, and, of a mute, its spelling (`!12`).
 */
function raisedToday(
  stored: unknown,
  numbers: { readonly escalation: unknown; readonly trouble: unknown },
): unknown {
  if (typeof stored === "string") return readRaised(stored);
  for (const kind of ["escalation", "trouble"] as const)
    if (typeof numbers[kind] === "number") return { kind, id: numbers[kind] };
  return stored;
}

/**
 * `one` (`what`) without a condition DevHub does not read (a kind or marks that are gone), said:
 * no pass would ever read it, so it is a record of what was said, and if it
 * stands, it does until somebody handles it.
 */
function withReadCondition(one: Stored, what: string, said: string[]): Stored {
  const { condition, ...rest } = one;
  if (condition === undefined || conditionFrom(condition) !== undefined)
    return one;
  said.push(
    `${what}「${String(one["title"])}」 was kept without its condition, which this DevHub does not read: ${JSON.stringify(condition)}. DevHub does not see by it any more when what it was about is over.`,
  );
  return rest;
}

/**
 * An escalation: a kind no longer raised as what it is now (`retiredKind`);
 * what one put back is held under (`raisedToday`);
 * the reason of a screening that failed (`withReason`); and the copy of the answer owed to the main leader, recorded before it
 * held the words, given them (`wordsOf`). What is left out is added to `said`.
 */
export function escalationToday(
  { screened, ...one }: Stored,
  said: string[],
): Stored {
  const { kind, leaderCopy: copy, screener, draft } = one;
  const { by: drafter, ...drafted } = isRecord(draft) ? draft : {};
  const now =
    typeof kind === "string" && !isEscalationKind(kind)
      ? retiredKind(kind, one["step"])
      : undefined;
  return {
    ...withReadCondition(one, `!${String(one["id"])}`, said),
    ...(now === undefined ? {} : { kind: now }),
    ...(isRecord(draft)
      ? {
          draft: isRecord(drafted["held"])
            ? { ...drafted, held: heldToday(drafted["held"]) }
            : drafted,
        }
      : {}),
    ...screenedToday(one, drafter, screened),
    ...(isRecord(screener) && screener["verdict"] === "failed"
      ? { screener: withReason(screener) }
      : {}),
    ...(isRecord(copy) &&
    !listIn(copy["words"]).some(
      (piece) => isRecord(piece) && typeof piece["text"] === "string",
    )
      ? { leaderCopy: { ...copy, words: [wordsOf(one)] } }
      : {}),
  };
}

/**
 * Who raised escalation `one` and the leader's check of it (`Reported`): the
 * raiser once on its draft (`drafter`) or its screening (`by`), the caller
 * with no agent named there in words; its release once a field of its own
 * (`screened`), its screening gone with it.
 */
function screenedToday(
  { raisedBy, screening }: Stored,
  drafter: unknown,
  screened: unknown,
): Stored {
  const { by, ...rest } = isRecord(screening) ? screening : {};
  const raiser = [raisedBy, drafter, by].find(
    (each) => typeof each === "string" && each !== OUTSIDE_RAISER,
  );
  return {
    ...(raiser === undefined ? {} : { raisedBy: raiser }),
    ...(screened === undefined
      ? isRecord(screening)
        ? { screening: rest }
        : {}
      : { screening: { released: screened } }),
  };
}

function heldToday({ escalation, trouble, under, ...held }: Stored): Stored {
  return { ...held, under: raisedToday(under, { escalation, trouble }) };
}

/** The words escalation `one` was answered with, from its own record; not there: said. */
function wordsOf(one: unknown): {
  readonly text: string;
  readonly option?: string;
} {
  const answer = isRecord(one) && isRecord(one["answer"]) ? one["answer"] : {};
  const { markdown, option } = answer;
  const chosen = typeof option === "string" ? { option } : {};
  return typeof markdown === "string" && markdown !== ""
    ? { text: markdown, ...chosen }
    : { text: "(この記録に答えの言葉は残っていません)", ...chosen };
}

/**
 * The kinds DevHub kept before an escalation's kind became what its answer
 * does by rule, and what each is now: a `proceed` that named a
 * step is that step's `approval`; one that named none, a
 * `blocked_by_mechanism`, an `observed`, and DevHub's `sign_in` and
 * `member_failed` (a member's stop, a trouble now: `RETIRED_STOP_CONDITIONS`)
 * are plain `question`s, their buttons kept as they were raised.
 */
function retiredKind(kind: string, step: unknown): EscalationKind | undefined {
  switch (kind) {
    case "proceed":
      return typeof step === "string" && step !== "" ? "approval" : "question";
    case "blocked_by_mechanism":
    case "observed":
    case "sign_in":
    case "member_failed":
      return "question";
    default:
      return undefined;
  }
}

/**
 * What a report stood for by its `key`, a second name beside its condition
 * once: a member's stop, words that could not be checked, a report not
 * checked against the others.
 */
function keyCondition(key: unknown, taskId: unknown): Stored | undefined {
  const [, kind, marks] =
    /^(member_stopped|unseen_words|trouble_same) (.+)$/u.exec(
      typeof key === "string" ? key : "",
    ) ?? [];
  if (marks === undefined) return undefined;
  const agentId = agentIdWritten(marks.replace(/^agent=/u, ""));
  return kind === "member_stopped"
    ? isNumbered(taskId) && agentId !== undefined
      ? conditionJson(memberCondition(kind, numberOfTask(taskId), agentId))
      : undefined
    : { subject: subjectKey(DEVHUB_SUBJECT), kind, marks };
}

/**
 * A trouble: its reason (`withReason`); what it stands for as its
 * `condition`, once `ladder` on one raised by rule, and named by its `key`
 * alone on others (`keyCondition`); one handled by 「既知: 通知しない」 (`mute`)
 * is closed, the mute being the task's (`Task.suppressed`). Its origin is
 * who raised it: the ladder's (`rule`) are DevHub's, an `agent`'s are a
 * member's when it is one of `members`, else the leader's; the agent
 * (`agentId`, on DevHub's own the one its condition names already) its
 * raiser; and the leader's check of it (`Screening`) once its `review`.
 */
function troubleToday(
  { ladder, key, agentId, review, ...one }: Stored,
  members: ReadonlySet<unknown>,
  said: string[],
): Stored {
  const { taskId, handled } = one;
  const condition = isRecord(one["condition"])
    ? undefined
    : isRecord(ladder)
      ? ladder
      : keyCondition(key, taskId);
  return withReadCondition(
    {
      ...withReason(one),
      ...(condition === undefined ? {} : { condition }),
      ...(one["origin"] === "rule" ? { origin: "devhub" } : {}),
      ...(one["origin"] === "agent"
        ? { origin: members.has(agentId) ? "member" : "leader" }
        : {}),
      ...(agentId === undefined ||
      one["origin"] === "rule" ||
      one["origin"] === "devhub"
        ? {}
        : { raisedBy: agentId }),
      ...(isRecord(review)
        ? {
            screening:
              review["passed"] === undefined
                ? {}
                : { released: review["passed"] },
          }
        : {}),
      ...(isRecord(handled) && handled["how"] === "mute"
        ? { handled: { ...handled, how: "close" } }
        : {}),
    },
    `trouble ${String(one["id"])}`,
    said,
  );
}

/** The ids of every agent of a task of `value`. */
function memberIds(value: Stored): ReadonlySet<unknown> {
  return new Set(
    listIn(value["tasks"]).flatMap((task) =>
      isRecord(task)
        ? listIn(task["agents"]).flatMap((one) =>
            isRecord(one) ? [one["agentId"]] : [],
          )
        : [],
    ),
  );
}
