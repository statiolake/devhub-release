/** A stored task read back, with its agents and what waits on it. */

import { agentIdWritten, isSessionId } from "../../ids.js";
import type { OtherEscalation, PersonWords } from "../../escalations.js";
import { raisedFrom } from "./raised.js";
import { isRowKind } from "../../condition.js";
import { isNumbered, taskId, escalationId } from "../../orchestrationIds.js";
import {
  checkTitle,
  finiteTime,
  isRecord,
  strings,
} from "../../escalationChecks.js";
import type { SuppressedEvent } from "../../escalationKinds.js";
import { type Estimate, ESTIMATES } from "../../plan.js";
import type { FolderObstacle } from "../../resumeObstacle.js";
import { TASK_SESSIONS_MAX, type TaskAgent } from "../../taskAgents.js";
import {
  checkIssueUrl,
  checkPullUrl,
  checkScopes,
  type CleanupHold,
  type Leftover,
  type AnswerDelivery,
  refuse,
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
  const id = value["id"];
  if (!isNumbered(id)) refuse(`${where}'s id is not a positive whole number.`);
  if (typeof value["title"] !== "string") refuse(`${where} has no title.`);
  const agents = Array.isArray(value["agents"]) ? value["agents"] : [];
  const request = value["request"];
  const done = value["done"];
  const rev = value["rev"];
  const premiseRev = value["premiseRev"];
  const estimate = value["estimate"];
  const deadline = value["deadline"];
  const scope = strings(value["scope"], `${where}'s scope`);
  return {
    id: taskId(id),
    title: checkTitle(value["title"], "a task"),
    rev: typeof rev === "number" && Number.isInteger(rev) && rev >= 1 ? rev : 1,
    // Kept before the split: its rev.
    premiseRev:
      typeof premiseRev === "number" &&
      Number.isInteger(premiseRev) &&
      premiseRev >= 1
        ? premiseRev
        : typeof rev === "number" && Number.isInteger(rev) && rev >= 1
          ? rev
          : 1,
    ...((ESTIMATES as readonly unknown[]).includes(estimate)
      ? { estimate: estimate as Estimate }
      : {}),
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
            ...(typeof deadline["escalated"] === "number"
              ? { escalated: deadline["escalated"] }
              : {}),
          },
        }
      : {}),
    // A file from before one controlling Issue (`links`, `linkLabels`,
    // `relations`) was converted with version 6 (`migrateTasksV5`,
    // `../old/oneIssuePerTask.ts`): only what the task keeps now is read.
    ...(typeof value["issue"] === "string"
      ? { issue: checkIssueUrl(value["issue"]) }
      : {}),
    pulls: strings(value["pulls"], `${where}'s pull requests`).map(
      checkPullUrl,
    ),
    agents: agents.map((one: unknown, at: number) =>
      agentFrom(one, `${where}'s agent ${String(at + 1)}`),
    ),
    ...primaryFrom(value["primary"], agents, where),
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
    ...(isRecord(done)
      ? {
          done: {
            at: finiteTime(done["at"], `${where}'s completion`),
            ...(typeof done["note"] === "string" && done["note"] !== ""
              ? { note: done["note"] }
              : {}),
          },
        }
      : {}),
    // `lastReview` (the retired 完了 review) is the loader's to drop, said
    // (`../old/leftovers.ts`, `withoutLeftovers`).
    ...(isRecord(done) ? {} : approvalsFrom(value["approvals"])),
    ...(isRecord(done) ? {} : placedFrom(value["placed"])),
    ...(isRecord(done) ? {} : suppressedFrom(value["suppressed"])),
    ...(Array.isArray(value["metWaits"])
      ? {
          metWaits: value["metWaits"].filter(
            (one): one is string => typeof one === "string",
          ),
        }
      : {}),
    // The loop's fields (`queuedStart`, `lastNeedsHandling`: the retired
    // run queue's and reminder's) are the loader's to drop, said.
    ...(isRecord(done) ? {} : failedActsFrom(value["failedActs"])),
    ...(isRecord(done) ? {} : cleanupHoldFrom(value["cleanupHold"])),
    ...(isRecord(done) ? {} : wordsFrom(value["instruction"])),
    ...(isRecord(done)
      ? {}
      : escalationAnswersFrom(value["escalationAnswers"], where)),
    ...(!isRecord(done) && value["pinned"] === true
      ? { pinned: true as const }
      : {}),
    ...(!isRecord(done) &&
    typeof value["priority"] === "number" &&
    Number.isFinite(value["priority"])
      ? { priority: value["priority"] }
      : {}),
  };
}

function agentFrom(value: unknown, where: string): TaskAgent {
  if (!isRecord(value)) refuse(`${where} is not an agent.`);
  const agentId = agentIdWritten(value["agentId"]);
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
    ...(presentation === "gui" || presentation === "tui"
      ? { presentation }
      : {}),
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
            (id) => agentIdWritten(id) ?? [],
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

/**
 * A record's `folderGone`, when it is one; anything else is no record of
 * it (the resume asks again).
 */
function folderGoneFrom(
  value: unknown,
): { readonly folderGone: FolderObstacle } | Record<string, never> {
  if (!isRecord(value) || typeof value["folder"] !== "string") return {};
  const folder = value["folder"];
  if (value["kind"] === "folder_file")
    return { folderGone: { kind: "folder_file", folder } };
  const clones = value["clones"];
  if (
    value["kind"] === "clone_unknown" &&
    Array.isArray(clones) &&
    clones.every((one) => typeof one === "string")
  )
    return {
      folderGone: { kind: "clone_unknown", folder, clones: clones as string[] },
    };
  return {};
}

/**
 * A task's `primary`, read back: one of its agents' ids, or refused — a
 * primary that names no agent of the task is a corrupt file, not a task
 * with no primary.
 */
function primaryFrom(
  value: unknown,
  agents: readonly unknown[],
  where: string,
): Pick<Task, "primary"> {
  if (value === undefined) return {};
  const primary = agentIdWritten(value);
  if (
    primary === undefined ||
    !agents.some((one) => isRecord(one) && one["agentId"] === primary)
  )
    refuse(
      `${where}'s primary ${JSON.stringify(value)} is not one of its agents.`,
    );
  return { primary };
}

/** A task's `suppressed`, read back; one that does not read is left out. */
function suppressedFrom(value: unknown): { suppressed?: Task["suppressed"] } {
  if (!Array.isArray(value)) return {};
  const suppressed = value.flatMap((one): SuppressedEvent[] => {
    if (!isRecord(one)) return [];
    const { event, subject, at } = one;
    const by = raisedFrom(one["by"]);
    if (
      typeof event !== "string" ||
      !isRowKind(event) ||
      typeof subject !== "string" ||
      by === undefined ||
      typeof at !== "number"
    )
      return [];
    return [
      {
        event,
        subject,
        by,
        at,
      },
    ];
  });
  return suppressed.length === 0 ? {} : { suppressed };
}

/** A task's `placed`, read back; one that does not read is left out. */
function placedFrom(value: unknown): { placed?: TaskPlacement } {
  if (!isRecord(value)) return {};
  const { project, state, lane, assignees, at } = value;
  if (
    typeof project !== "string" ||
    project === "" ||
    typeof state !== "string" ||
    state === "" ||
    (lane !== null && typeof lane !== "string") ||
    !Array.isArray(assignees) ||
    !assignees.every((one) => typeof one === "string") ||
    typeof at !== "number"
  )
    return {};
  return {
    placed: { project, state, lane, assignees: assignees as string[], at },
  };
}

/** A task's `approvals`, read back; one that does not read is left out. */
function approvalsFrom(value: unknown): { approvals?: Task["approvals"] } {
  if (!isRecord(value)) return {};
  const approvals = Object.fromEntries(
    Object.entries(value).flatMap(([step, one]) =>
      isRecord(one) &&
      step !== "" &&
      isNumbered(one["escalation"]) &&
      typeof one["at"] === "number"
        ? [
            [
              step,
              {
                escalation: escalationId(one["escalation"]),
                at: one["at"],
                ...(one["entered"] === true ? { entered: true as const } : {}),
              },
            ] as const,
          ]
        : [],
    ),
  );
  return Object.keys(approvals).length === 0 ? {} : { approvals };
}

/** Pictures' paths as kept: a list of strings, none empty; else none. */
function picturesFrom(value: unknown): {
  readonly pictures?: readonly string[];
} {
  if (!Array.isArray(value)) return {};
  const paths = value.filter(
    (one): one is string => typeof one === "string" && one !== "",
  );
  return paths.length === 0 ? {} : { pictures: paths };
}

function wordsFrom(value: unknown): Pick<Task, "instruction"> {
  if (!Array.isArray(value)) return {};
  const words = value.flatMap((one): TaskWords[] =>
    isRecord(one) &&
    (one["from"] === "person" ||
      one["from"] === "leader" ||
      one["from"] === "devhub") &&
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
 * A task's answers waiting for the leader, read back. One that does not
 * read is the person's answer lost: the file is refused, never read
 * without it (`answerFrom`).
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

/** One answer for the leader as kept (`AnswerDelivery`); undefined: it does not read. */
export function answerFrom(value: unknown): AnswerDelivery | undefined {
  if (
    !isRecord(value) ||
    !isNumbered(value["escalation"]) ||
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
      if (
        !isRecord(one) ||
        !isNumbered(one["id"]) ||
        !isNumbered(one["taskId"]) ||
        typeof one["title"] !== "string"
      )
        return undefined;
      others.push({
        id: escalationId(one["id"]),
        taskId: taskId(one["taskId"]),
        title: one["title"],
      });
    }
  }
  const accepted = value["accepted"];
  return {
    escalation: escalationId(value["escalation"]),
    at: value["at"],
    title: value["title"],
    ...(typeof value["contact"] === "string"
      ? { contact: value["contact"] }
      : {}),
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

/** A cleanup's hold read back; undefined when it does not read. */
function cleanupHoldFrom(value: unknown): { cleanupHold?: CleanupHold } {
  if (!isRecord(value)) return {};
  const { what, why, note, leftovers, at, keepWorktrees, worktrees } = value;
  if (
    (what !== "完了" && what !== "外す") ||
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
