/** A stored escalation read back. */

import { linkId } from "../../github.js";
import {
  refuse,
  identityFrom,
  checkLinks,
  checkMarkdown,
  checkOptions,
  checkTitle,
  finiteTime,
  strings,
} from "../../escalationChecks.js";
import { isRecord, stringsIn, listIn } from "../../record.js";
import { type RaisedBy, isRaisedBy } from "../../screening.js";
import {
  type AgentId,
  type EscalationId,
  readId,
  type TaskId,
} from "../../ids.js";
import { reportedFrom } from "./screening.js";
import { conditionFrom } from "./condition.js";
import { raisedFrom } from "./raised.js";
import type { EscalationNumber } from "../../orchestrationNumbers.js";
import {
  type EscalationKind,
  type EventSuppression,
  isEscalationKind,
  suppressionOf,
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

const optionIn = (stored: Readonly<Record<string, unknown>>) =>
  typeof stored["option"] === "string" ? { option: stored["option"] } : {};

/**
 * Refused when it does not read. Every one has its origin and kind.
 */
export function escalationFrom(value: unknown, where: string): Escalation {
  if (!isRecord(value)) refuse(`${where} is not an escalation.`);
  const taskId = readId<TaskId>(value["taskId"]);
  if (taskId === undefined) refuse(`${where} is on no task.`);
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
    ...identityFrom<EscalationId, EscalationNumber>(value, where),
    taskId,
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
            ...optionIn(answer),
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

interface ReadKind {
  readonly origin: RaisedBy;
  readonly kind: EscalationKind;
}

function kindOf(value: Record<string, unknown>, where: string): ReadKind {
  const origin = value["origin"];
  if (!isRaisedBy(origin))
    refuse(
      `${where}'s origin ${JSON.stringify(value["origin"])} is not one (member, leader, devhub).`,
    );
  const kind = value["kind"];
  if (typeof kind !== "string" || !isEscalationKind(kind))
    refuse(`${where}'s kind ${JSON.stringify(kind)} is not one.`);
  return { origin, kind };
}

function draftFrom(value: Record<string, unknown>): EscalationDraft {
  const held = isRecord(value["held"]) ? value["held"] : {};
  const under = raisedFrom(held["under"]);
  return {
    ...(typeof held["at"] !== "number" || under === undefined
      ? {}
      : { held: { at: held["at"], under } }),
  };
}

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
  const agentId = readId<AgentId>(value["agentId"]);
  return {
    ...(isRecord(shown) &&
    typeof shown["pull"] === "string" &&
    typeof shown["head"] === "string"
      ? {
          shownHeads: {
            pull: linkId(shown["pull"]),
            head: shown["head"],
            ...(typeof shown["own"] === "string" ? { own: shown["own"] } : {}),
          },
        }
      : {}),
    ...(isRecord(recommendation) && typeof recommendation["text"] === "string"
      ? {
          recommendation: {
            text: recommendation["text"],
            ...optionIn(recommendation),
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
    ...(stringsIn(value["checks"]).length === 0
      ? {}
      : { checks: stringsIn(value["checks"]) }),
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
  const words = listIn(value["words"]);
  return {
    leaderCopy: {
      who: typeof value["who"] === "string" ? value["who"] : "",
      words: words.filter(isRecord).flatMap((one) =>
        typeof one["text"] !== "string"
          ? []
          : [
              {
                text: one["text"],
                ...optionIn(one),
                ...(Array.isArray(one["pictures"])
                  ? { pictures: stringsIn(one["pictures"]) }
                  : {}),
              },
            ],
      ),
    },
  };
}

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

function suppressFrom(value: unknown): { suppress?: EventSuppression } {
  if (!isRecord(value)) return {};
  const event = value["event"];
  const cardId = value["cardId"];
  if (
    typeof event !== "string" ||
    (cardId !== undefined && typeof cardId !== "string")
  )
    return {};
  const suppress = suppressionOf(event, cardId);
  return suppress === undefined ? {} : { suppress };
}

/**
 * The "unknown" cause DevHub once stored where it knew none is left out too: it
 * says nothing.
 */
function causeFrom(value: unknown): { cause?: EscalationCause } {
  if (!isRecord(value) || typeof value["words"] !== "string") return {};
  const kinds = stringsIn(value["kinds"]);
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

function answeredByFrom(value: unknown): { by?: EscalationAnsweredBy } {
  if (!isRecord(value)) return {};
  const agentId = readId<AgentId>(value["agentId"]);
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
