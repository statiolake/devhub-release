/** A stored task read back, with its agents and what waits on it. */

import { gitHubItemUrl } from "../../github.js";
import { finiteNumber } from "../../jsonValue.js";
import { isOneOf } from "../../oneOf.js";
import {
  refuse,
  identityFrom,
  checkTitle,
  finiteTime,
  strings,
} from "../../escalationChecks.js";
import {
  isRecord,
  isStringList,
  stringsIn,
  filledStringsIn,
  listIn,
} from "../../record.js";
import {
  type AgentId,
  type EscalationId,
  isSessionId,
  readId,
  type TaskId,
} from "../../ids.js";
import type { OtherEscalation, PersonWords } from "../../escalations.js";
import { raisedFrom } from "./raised.js";
import {
  type EscalationNumber,
  isNumbered,
  type TaskNumber,
} from "../../orchestrationNumbers.js";
import { type SuppressedEvent, suppressionOf } from "../../escalationKinds.js";
import { ESTIMATES } from "../../plan.js";
import type { FolderObstacle } from "../../resumeObstacle.js";
import { TASK_SESSIONS_MAX, type TaskAgent } from "../../taskAgents.js";
import { isAgentPresentation } from "../../agentProfile.js";
import {
  checkIssueUrl,
  checkPullUrl,
  checkScopes,
  type CleanupHold,
  type Leftover,
  type AnswerDelivery,
  isTaskEnd,
  isWordsFrom,
  type Task,
  type TaskPlacement,
  type TaskWords,
  type TaskWorktree,
} from "../../tasks.js";
import { failedActsFrom } from "./failure.js";
import { isMachineId, type MachineId } from "../../machineId.js";

export function taskFrom(value: unknown, index: number): Task {
  const where = `task ${String(index + 1)}`;
  if (!isRecord(value)) refuse(`${where} is not a task.`);
  if (typeof value["title"] !== "string") refuse(`${where} has no title.`);
  const agents = listIn(value["agents"]);
  const request = value["request"];
  const rev = isNumbered(value["rev"]) ? value["rev"] : 1;
  const premiseRev = value["premiseRev"];
  const estimate = value["estimate"];
  const deadline = value["deadline"];
  const scope = strings(value["scope"], `${where}'s scope`);
  const priority = finiteNumber(value["priority"]);
  return {
    ...identityFrom<TaskId, TaskNumber>(value, where),
    title: checkTitle(value["title"], "a task"),
    rev,
    // Kept before the split: its rev.
    premiseRev: isNumbered(premiseRev) ? premiseRev : rev,
    ...(isOneOf(ESTIMATES, estimate) ? { estimate } : {}),
    ...(scope.length === 0 ? {} : { scope: checkScopes(scope) }),
    ...(value["ephemeral"] === true ? { ephemeral: true as const } : {}),
    ...(value["tracking"] === true ? { tracking: true as const } : {}),
    ...(isRecord(deadline) &&
    typeof deadline["at"] === "number" &&
    typeof deadline["setAt"] === "number" &&
    typeof deadline["weight0"] === "number"
      ? {
          deadline: {
            at: deadline["at"],
            setAt: deadline["setAt"],
            weight0: deadline["weight0"],
          },
        }
      : {}),
    ...(typeof value["issue"] === "string"
      ? { issue: checkIssueUrl(value["issue"]) }
      : {}),
    pulls: strings(value["pulls"], `${where}'s pull requests`).map(
      checkPullUrl,
    ),
    agents: agents.map((one: unknown, at: number) =>
      agentFrom(one, `${where}'s agent ${String(at + 1)}`),
    ),
    ...memberFrom(value["memberId"], agents, where),
    ...(isRecord(request) && typeof request["text"] === "string"
      ? {
          request: {
            text: request["text"],
            at: finiteTime(request["at"], `${where}'s request time`),
            ...(typeof request["sentAt"] === "number"
              ? { sentAt: request["sentAt"] }
              : {}),
          },
        }
      : {}),
    createdAt: finiteTime(value["createdAt"], `${where}'s creation`),
    updatedAt: finiteTime(value["updatedAt"], `${where}'s update`),
    ...approvalsFrom(value["approvals"]),
    ...placedFrom(value["placed"]),
    ...suppressedFrom(value["suppressed"]),
    ...(Array.isArray(value["metWaits"])
      ? {
          metWaits: stringsIn(value["metWaits"]),
        }
      : {}),
    ...failedActsFrom(value["failedActs"]),
    ...cleanupHoldFrom(value["cleanupHold"]),
    ...wordsFrom(value["instruction"]),
    ...escalationAnswersFrom(value["escalationAnswers"], where),
    ...(value["pinned"] === true ? { pinned: true as const } : {}),
    ...(priority === undefined ? {} : { priority }),
  };
}

function agentFrom(value: unknown, where: string): TaskAgent {
  if (!isRecord(value)) refuse(`${where} is not an agent.`);
  const agentId = readId<AgentId>(value["agentId"]);
  const name = value["name"];
  if (agentId === undefined) refuse(`${where} has no agent id.`);
  const text = (key: string) =>
    typeof value[key] === "string" ? { [key]: value[key] } : {};
  const presentation = value["presentation"];
  return {
    agentId,
    name: typeof name === "string" ? name : agentId,
    ...(value["named"] === true ? { named: true } : {}),
    ...text("profileId"),
    ...text("kind"),
    ...text("model"),
    ...text("effort"),
    ...(() => {
      const runs = value["runs"];
      if (!isRecord(runs)) return {};
      const model = runs["model"];
      const effort = runs["effort"];
      if (typeof model !== "string" && typeof effort !== "string") return {};
      return {
        runs: {
          ...(typeof model === "string" ? { model } : {}),
          ...(typeof effort === "string" ? { effort } : {}),
        },
      };
    })(),
    ...(isAgentPresentation(presentation) ? { presentation } : {}),
    ...(value["machine"] === undefined
      ? {}
      : { machine: machineOfAgent(value["machine"], where) }),
    ...text("folder"),
    ...text("branch"),
    sessions: strings(value["sessions"], `${where}'s sessions`)
      .filter(isSessionId)
      .slice(-TASK_SESSIONS_MAX),
    ...(value["ranAs"] === undefined
      ? {}
      : {
          ranAs: strings(value["ranAs"], `${where}'s earlier ids`).flatMap(
            (id) => readId<AgentId>(id) ?? [],
          ),
        }),
    boundAt: finiteTime(value["boundAt"], `${where}'s binding`),
    ...(typeof value["seenAt"] === "number" ? { seenAt: value["seenAt"] } : {}),
    ...(typeof value["stoppedAt"] === "number"
      ? { stoppedAt: value["stoppedAt"] }
      : {}),
    ...text("sessionGone"),
    ...folderGoneFrom(value["folderGone"]),
    ...(typeof value["workedAt"] === "number"
      ? { workedAt: value["workedAt"] }
      : {}),
    ...(typeof value["directTalk"] === "number"
      ? { directTalk: value["directTalk"] }
      : {}),
  } as TaskAgent;
}

/** Anything that is no record of it is left out: the resume asks again. */
function folderGoneFrom(
  value: unknown,
): { readonly folderGone: FolderObstacle } | Record<string, never> {
  if (!isRecord(value) || typeof value["folder"] !== "string") return {};
  const folder = value["folder"];
  if (value["kind"] === "folder_file")
    return { folderGone: { kind: "folder_file", folder } };
  const clones = value["clones"];
  if (value["kind"] === "clone_unknown" && isStringList(clones))
    return {
      folderGone: { kind: "clone_unknown", folder, clones: clones as string[] },
    };
  return {};
}

export function taskJson({
  issue,
  pulls,
  ...task
}: Task): Record<string, unknown> {
  return {
    ...task,
    ...(issue === undefined ? {} : { issue: gitHubItemUrl(issue) }),
    pulls: pulls.map(gitHubItemUrl),
  };
}

/**
 * A task's member: one of its agents' ids, or refused —
 * a stored one that names no agent of the task is a corrupt file, not a task
 * with no member.
 */
function memberFrom(
  value: unknown,
  agents: readonly unknown[],
  where: string,
): Pick<Task, "memberId"> {
  if (value === undefined) return {};
  const memberId = readId<AgentId>(value);
  if (
    memberId === undefined ||
    !agents.some((one) => isRecord(one) && one["agentId"] === memberId)
  )
    refuse(
      `${where}'s member ${JSON.stringify(value)} is not one of its agents.`,
    );
  return { memberId };
}

function suppressedFrom(value: unknown): { suppressed?: Task["suppressed"] } {
  if (!Array.isArray(value)) return {};
  const suppressed = value.flatMap((one): SuppressedEvent[] => {
    if (!isRecord(one)) return [];
    const { event, cardId, at } = one;
    const by = raisedFrom(one["by"]);
    if (
      typeof event !== "string" ||
      (cardId !== undefined && typeof cardId !== "string") ||
      by === undefined ||
      typeof at !== "number"
    )
      return [];
    const mute = suppressionOf(event, cardId);
    return mute === undefined ? [] : [{ ...mute, by, at }];
  });
  return suppressed.length === 0 ? {} : { suppressed };
}

function placedFrom(value: unknown): { placed?: TaskPlacement } {
  if (!isRecord(value)) return {};
  const { project, state, lane, assignees, at } = value;
  if (
    typeof project !== "string" ||
    project === "" ||
    typeof state !== "string" ||
    state === "" ||
    (lane !== null && typeof lane !== "string") ||
    !isStringList(assignees) ||
    typeof at !== "number"
  )
    return {};
  return {
    placed: { project, state, lane, assignees: assignees as string[], at },
  };
}

function approvalsFrom(value: unknown): { approvals?: Task["approvals"] } {
  if (!isRecord(value)) return {};
  const approvals = Object.fromEntries(
    Object.entries(value).flatMap(([step, one]) => {
      const escalationId = isRecord(one)
        ? readId<EscalationId>(one["escalationId"])
        : undefined;
      return isRecord(one) &&
        step !== "" &&
        escalationId !== undefined &&
        typeof one["at"] === "number"
        ? [
            [
              step,
              {
                escalationId,
                at: one["at"],
                ...(one["entered"] === true ? { entered: true as const } : {}),
              },
            ] as const,
          ]
        : [];
    }),
  );
  return Object.keys(approvals).length === 0 ? {} : { approvals };
}

function picturesFrom(value: unknown): {
  readonly pictures?: readonly string[];
} {
  const paths = filledStringsIn(value);
  return paths.length === 0 ? {} : { pictures: paths };
}

function wordsFrom(value: unknown): Pick<Task, "instruction"> {
  if (!Array.isArray(value)) return {};
  const words = value.flatMap((one): TaskWords[] =>
    isRecord(one) &&
    isWordsFrom(one["from"]) &&
    typeof one["text"] === "string" &&
    typeof one["at"] === "number"
      ? [
          {
            from: one["from"],
            text: one["text"],
            at: one["at"],
            ...picturesFrom(one["pictures"]),
          },
        ]
      : [],
  );
  return words.length === 0 ? {} : { instruction: words };
}

/**
 * One that does not read is the person's answer lost: the file is refused,
 * never read without it.
 */
function escalationAnswersFrom(
  value: unknown,
  where: string,
): Pick<Task, "escalationAnswers"> {
  if (value === undefined) return {};
  if (!Array.isArray(value))
    refuse(`${where}'s answers for the leader are not a list.`);
  const answers = value.map((one: unknown, at: number) => {
    const read = answerFrom(one);
    if (read === undefined)
      refuse(
        `${where}'s answer ${String(at + 1)} for the leader does not read: ${JSON.stringify(one)}.`,
      );
    return read;
  });
  return answers.length === 0 ? {} : { escalationAnswers: answers };
}

export function answerFrom(value: unknown): AnswerDelivery | undefined {
  if (!isRecord(value)) return undefined;
  const escalationId = readId<EscalationId>(value["escalationId"]);
  const { number } = value;
  if (
    escalationId === undefined ||
    !isNumbered(number) ||
    typeof value["at"] !== "number" ||
    typeof value["title"] !== "string" ||
    !Array.isArray(value["answers"])
  )
    return undefined;
  const answers: PersonWords[] = [];
  for (const one of value["answers"]) {
    if (!isRecord(one) || typeof one["text"] !== "string") return undefined;
    answers.push({
      text: one["text"],
      ...(typeof one["option"] === "string" ? { option: one["option"] } : {}),
      ...picturesFrom(one["pictures"]),
    });
  }
  const others: OtherEscalation[] = [];
  if (value["others"] !== undefined) {
    if (!Array.isArray(value["others"])) return undefined;
    for (const one of value["others"]) {
      if (!isRecord(one) || typeof one["title"] !== "string") return undefined;
      const taskId = readId<TaskId>(one["taskId"]);
      const { taskNumber } = one;
      if (taskId === undefined || !isNumbered(taskNumber)) return undefined;
      others.push({
        ...identityFrom<EscalationId, EscalationNumber>(one, "an answer"),
        taskId,
        taskNumber: taskNumber as TaskNumber,
        title: one["title"],
      });
    }
  }
  const accepted = value["accepted"];
  const contactId = readId<AgentId>(value["contactId"]);
  return {
    escalationId,
    number: number as EscalationNumber,
    at: value["at"],
    title: value["title"],
    ...(contactId === undefined ? {} : { contactId }),
    answers,
    ...(isRecord(accepted) && typeof accepted["recommendation"] === "string"
      ? { accepted: { recommendation: accepted["recommendation"] } }
      : {}),
    ...(typeof value["passed"] === "string" ? { passed: value["passed"] } : {}),
    ...(value["others"] === undefined ? {} : { others }),
    ...(value["othersFollow"] === true ? { othersFollow: true as const } : {}),
    ...(value["sifting"] === true ? { sifting: true as const } : {}),
  };
}

function isLeftover(value: unknown): value is Leftover {
  return (
    isRecord(value) &&
    typeof value["root"] === "string" &&
    typeof value["reason"] === "string"
  );
}

function cleanupHoldFrom(value: unknown): { cleanupHold?: CleanupHold } {
  if (!isRecord(value)) return {};
  const { what, why, note, leftovers, at, keepWorktrees, worktrees } = value;
  if (
    !isTaskEnd(what) ||
    typeof why !== "string" ||
    typeof at !== "number" ||
    !(keepWorktrees === undefined || keepWorktrees === true) ||
    !(note === undefined || typeof note === "string") ||
    !Array.isArray(leftovers) ||
    !leftovers.every(isLeftover) ||
    !(
      worktrees === undefined ||
      (Array.isArray(worktrees) && worktrees.every(isTaskWorktree))
    )
  )
    return {};
  return {
    cleanupHold: {
      what,
      why,
      ...(note === undefined ? {} : { note }),
      leftovers: leftovers.map(({ root, reason }) => ({ root, reason })),
      at,
      ...(keepWorktrees === true ? { keepWorktrees: true as const } : {}),
      ...(worktrees === undefined
        ? {}
        : { worktrees: worktrees as TaskWorktree[] }),
    },
  };
}

function machineOfAgent(value: unknown, where: string): MachineId {
  if (!isMachineId(value)) refuse(`${where} is on no machine DevHub knows.`);
  return value;
}

function isTaskWorktree(value: unknown): value is TaskWorktree {
  return (
    isRecord(value) &&
    isMachineId(value["machine"]) &&
    typeof value["root"] === "string" &&
    typeof value["mainWorktree"] === "string" &&
    (value["looseTold"] === undefined || typeof value["looseTold"] === "number")
  );
}
