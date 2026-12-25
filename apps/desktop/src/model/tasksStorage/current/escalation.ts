/**
 * A stored escalation read back: its JSON checked into an `Escalation`.
 */

import type { RaisedBy } from "../../screening.js";
import { agentIdWritten } from "../../ids.js";
import { originFrom, reportedFrom } from "./screening.js";
import { isRowKind } from "../../condition.js";
import { conditionFrom } from "./condition.js";
import { raisedFrom } from "./raised.js";
import { isNumbered, taskId, escalationId } from "../../orchestrationIds.js";
import {
  checkLinks,
  checkMarkdown,
  checkOptions,
  checkTitle,
  finiteTime,
  isRecord,
  refuse,
  strings,
} from "../../escalationChecks.js";
import {
  type EscalationKind,
  type EventSuppression,
  isEscalationKind,
} from "../../escalationKinds.js";
import {
  type Escalation,
  type EscalationAnsweredBy,
  type EscalationCause,
  type EscalationDraft,
  type EscalationScreener,
  isScreenerVerdict,
  type LeaderCopy,
  type ScreenerReturn,
} from "../../escalations.js";
import { reasonFrom } from "./failure.js";

/**
 * One escalation read back from the file; refused when it does not read.
 * One from before the kinds was converted with the file's version 6
 * (`migrateTasksV5`): every one here has its origin and kind.
 */
export function escalationFrom(value: unknown, where: string): Escalation {
  if (!isRecord(value)) refuse(`${where} is not an escalation.`);
  const id = value["id"];
  if (!isNumbered(id)) refuse(`${where}'s id is not a positive whole number.`);
  const task = value["taskId"];
  if (!isNumbered(task))
    refuse(`${where}'s task is not a positive whole number.`);
  for (const gone of [
    "workflowState",
    "subject",
    "repeats",
    "prompt",
    "rule",
    "addenda",
  ])
    if (value[gone] !== undefined)
      refuse(
        `${where} has \`${gone}\`, which no escalation of this version has (a file of an older DevHub is converted when it is read).`,
      );
  if (typeof value["title"] !== "string") refuse(`${where} has no title.`);
  const question = value["question"];
  if (!isRecord(question) || typeof question["markdown"] !== "string")
    refuse(`${where} has no question.`);
  const read = kindOf(value, where);
  const options = checkOptions(
    strings(question["options"], `${where}'s options`),
  );
  const answer = value["answer"];
  if (answer !== undefined && !isRecord(answer))
    refuse(`${where}'s answer is not a record.`);
  const withdrawn = value["withdrawn"];
  if (withdrawn !== undefined && !isRecord(withdrawn))
    refuse(`${where}'s withdrawal is not a record.`);
  return {
    id: escalationId(id),
    taskId: taskId(task),
    title: checkTitle(value["title"]),
    question: {
      markdown: checkMarkdown(question["markdown"]),
      at: finiteTime(question["at"], `${where}'s question time`),
      ...(options === undefined ? {} : { options }),
    },
    ...checkLinks(
      strings(value["links"], `${where}'s links`),
      labelsFrom(value["linkLabels"], where),
    ),
    createdAt: finiteTime(value["createdAt"], `${where}'s creation`),
    ...(answer === undefined
      ? {}
      : {
          answer: {
            markdown: checkMarkdown(
              typeof answer["markdown"] === "string" ? answer["markdown"] : "",
              `${where}'s answer`,
            ),
            at: finiteTime(answer["at"], `${where}'s answer time`),
            ...(typeof answer["option"] === "string"
              ? { option: answer["option"] }
              : {}),
            ...(answer["accepted"] === true ? { accepted: true as const } : {}),
            ...(answer["quickReply"] === true
              ? { quickReply: true as const }
              : {}),
            ...answeredByFrom(answer["by"]),
          },
        }),
    ...(withdrawn === undefined || answer !== undefined
      ? {}
      : {
          withdrawn: {
            at: finiteTime(withdrawn["at"], `${where}'s withdrawal time`),
            ...(typeof withdrawn["note"] === "string" &&
            withdrawn["note"] !== ""
              ? { note: withdrawn["note"] }
              : {}),
          },
        }),
    ...ruleFieldsFrom(value),
    origin: read.origin,
    kind: read.kind,
    // A step is an approval's alone (`checkStep`).
    ...(read.kind === "approval" && typeof value["step"] === "string"
      ? { step: value["step"] }
      : {}),
    ...conditionFieldsFrom(value, where),
  };
}

function labelsFrom(
  value: unknown,
  where: string,
): Readonly<Record<string, string>> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) refuse(`${where}'s link labels are not a record.`);
  return Object.fromEntries(
    Object.entries(value).map(([link, label]) => {
      if (typeof label !== "string")
        refuse(`${where}'s label of ${link} is not text.`);
      return [link, label];
    }),
  );
}

/** The condition, read back; refused when it does not read. */
function conditionFieldsFrom(
  value: Record<string, unknown>,
  where: string,
): Pick<Escalation, "condition"> {
  if (value["condition"] === undefined) return {};
  const condition = conditionFrom(value["condition"]);
  if (condition === undefined)
    refuse(`${where}'s condition is not a subject, a kind and marks.`);
  return { condition };
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}

/** What a stored escalation is (`escalationFrom`). */
interface ReadKind {
  readonly origin: RaisedBy;
  readonly kind: EscalationKind;
}

/**
 * A stored escalation's origin and kind, both as this DevHub knows them;
 * refused otherwise.
 */
function kindOf(value: Record<string, unknown>, where: string): ReadKind {
  const origin = originFrom(value["origin"]);
  if (origin === undefined)
    refuse(
      `${where}'s origin ${JSON.stringify(value["origin"])} is not one (member, leader, devhub).`,
    );
  const kind = value["kind"];
  if (typeof kind !== "string" || !isEscalationKind(kind))
    refuse(`${where}'s kind ${JSON.stringify(kind)} is not one.`);
  return { origin, kind };
}

/** A stored `Escalation.draft`, read back. */
function draftFrom(value: Record<string, unknown>): EscalationDraft {
  const held = isRecord(value["held"]) ? value["held"] : {};
  const under = raisedFrom(held["under"]);
  return {
    ...(typeof held["at"] !== "number" || under === undefined
      ? {}
      : { held: { at: held["at"], under } }),
  };
}

/** The recommendation and the rule's fields, read back. */
function ruleFieldsFrom(
  value: Record<string, unknown>,
): Partial<
  Pick<
    Escalation,
    | "recommendation"
    | "agentId"
    | "cause"
    | "screening"
    | "screener"
    | "returns"
    | "summary"
    | "checks"
    | "draft"
    | "raisedBy"
    | "suppress"
    | "shownHeads"
    | "notStanding"
    | "leaderCopy"
    | "leaderTold"
  >
> {
  const recommendation = value["recommendation"];
  const shown = value["shownHeads"];
  const agentId = agentIdWritten(value["agentId"]);
  return {
    ...(isRecord(shown) &&
    typeof shown["pull"] === "string" &&
    typeof shown["head"] === "string"
      ? {
          shownHeads: {
            pull: shown["pull"],
            head: shown["head"],
            ...(typeof shown["own"] === "string" ? { own: shown["own"] } : {}),
          },
        }
      : {}),
    ...(isRecord(recommendation) && typeof recommendation["text"] === "string"
      ? {
          recommendation: {
            text: recommendation["text"],
            ...(typeof recommendation["option"] === "string"
              ? { option: recommendation["option"] }
              : {}),
            reversible: recommendation["reversible"] === true,
            ...(typeof recommendation["undo"] === "string"
              ? { undo: recommendation["undo"] }
              : {}),
          },
        }
      : {}),
    ...reportedFrom(value),
    ...screenerFrom(value["screener"]),
    ...returnsFrom(value["returns"]),
    ...(typeof value["summary"] === "string" && value["summary"] !== ""
      ? { summary: value["summary"] }
      : {}),
    ...(textList(value["checks"]).length === 0
      ? {}
      : { checks: textList(value["checks"]) }),
    ...(isRecord(value["draft"]) ? { draft: draftFrom(value["draft"]) } : {}),
    ...suppressFrom(value["suppress"]),
    ...(value["notStanding"] === true ? { notStanding: true as const } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
    ...causeFrom(value["cause"]),
    ...leaderCopyFrom(value["leaderCopy"]),
    ...(typeof value["leaderTold"] === "number"
      ? { leaderTold: value["leaderTold"] }
      : {}),
  };
}

/**
 * The copy owed to the main leader, read back. Never dropped while it is
 * there at all: a field that does not read is left out of it, and the copy
 * still goes (the escalation's own text is its substance).
 */
function leaderCopyFrom(value: unknown): { leaderCopy?: LeaderCopy } {
  if (!isRecord(value)) return {};
  const words = Array.isArray(value["words"]) ? value["words"] : [];
  return {
    leaderCopy: {
      who: typeof value["who"] === "string" ? value["who"] : "",
      words: words.filter(isRecord).flatMap((one) =>
        typeof one["text"] !== "string"
          ? []
          : [
              {
                text: one["text"],
                ...(typeof one["option"] === "string"
                  ? { option: one["option"] }
                  : {}),
                ...(Array.isArray(one["pictures"])
                  ? { pictures: textList(one["pictures"]) }
                  : {}),
              },
            ],
      ),
    },
  };
}

/** The screener's verdict, read back; one that does not read is left out. */
function screenerFrom(value: unknown): { screener?: EscalationScreener } {
  if (!isRecord(value)) return {};
  const { at, verdict, reason } = value;
  if (typeof at !== "number" || typeof verdict !== "string") return {};
  if (verdict === "failed") {
    const why = reasonFrom(reason);
    return why === undefined ? {} : { screener: { at, verdict, reason: why } };
  }
  return isScreenerVerdict(verdict) && typeof reason === "string"
    ? { screener: { at, verdict, reason } }
    : {};
}

/** The times it was sent back, read back; one that does not read is left out. */
function returnsFrom(value: unknown): {
  returns?: readonly ScreenerReturn[];
} {
  if (!Array.isArray(value)) return {};
  const returns = value
    .filter(isRecord)
    .flatMap(({ reason, reply }) =>
      typeof reason === "string" && typeof reply === "string"
        ? [{ reason, reply }]
        : [],
    );
  return returns.length === 0 ? {} : { returns };
}

/** A `suppress_event`'s event and subject, read back; one that does not read is left out. */
function suppressFrom(value: unknown): { suppress?: EventSuppression } {
  if (!isRecord(value)) return {};
  const event = value["event"];
  const subject = value["subject"];
  if (typeof event !== "string" || !isRowKind(event)) return {};
  if (typeof subject !== "string") return {};
  return { suppress: { event, subject } };
}

/**
 * `cause`, read back; one that does not read is left out, and so is the
 * "unknown" one DevHub once stored where it knew none (it says nothing).
 */
function causeFrom(value: unknown): { cause?: EscalationCause } {
  if (!isRecord(value) || typeof value["words"] !== "string") return {};
  const kinds = textList(value["kinds"]);
  if (
    kinds.length === 0 ||
    kinds.includes("unknown") ||
    value["words"] === "unknown" ||
    value["words"] === ""
  )
    return {};
  return {
    cause: {
      kinds,
      words: value["words"],
      ...(typeof value["fork"] === "string" ? { fork: value["fork"] } : {}),
      ...(value["followUp"] === true ? { followUp: true as const } : {}),
    },
  };
}

/** An answer's `by`, read back; anything that does not read is left out. */
function answeredByFrom(value: unknown): { by?: EscalationAnsweredBy } {
  if (!isRecord(value)) return {};
  const agentId = agentIdWritten(value["agentId"]);
  const reason = value["reason"];
  if (agentId === undefined) return {};
  if (typeof reason !== "string") return {};
  const undo = value["undo"];
  return {
    by: {
      agentId,
      reason,
      ...(typeof undo === "string" && undo !== "" ? { undo } : {}),
    },
  };
}
