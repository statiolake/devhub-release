/**
 * The one-time migration to one controlling Issue per task
 * (`docs/orchestrator.md`, "One controlling Issue", and the migration's
 * `Task.links` row). A tasks file from before it kept a task's links as a
 * list of URLs (`links`: Issues, pull requests, anything), with labels
 * (`linkLabels`) and hand-made relations (`relations`, `--under` /
 * `--not-under`). On load, once:
 *
 * - **Non-GitHub links and labels** are dropped (a task links nothing but
 *   its Issue and that Issue's pull requests), and said.
 * - **A task linking several Issues** is split into one task per Issue,
 *   as before (`withOneIssuePerTask`): T keeps the first Issue I1 and
 *   everything that is not another Issue's — its agents, escalations, pin,
 *   request, scope, the pull requests at the top or under I1. Each further
 *   Ik becomes a task of its own, Nk: titled 「<T's title> (<owner/repo#n>)」,
 *   with Ik and the pull requests put under Ik by hand; no agent,
 *   escalation, scope or start of T's. Its place in the plan is T's (it
 *   comes after what T comes after and before what comes after T; T's
 *   deadline copied), its priority just below T's (N2 right under T, N3
 *   under N2, …), above the next task down; with no number left between
 *   them, below every open task.
 * - **Pull requests** of an open task with an Issue stay on it: which of
 *   them GitHub relates to the Issue is the ordinary pull-request sync's to
 *   settle once GitHub is read, as for any task. Those of a task with no
 *   Issue cannot be placed without reading GitHub, so
 *   they are dropped: the task starts with none.
 *
 * Every change is a line for the main leader (a `links_changed` row of
 * the ledger), told once, and every thing dropped a line of its own for the
 * log (`said`). What is right afterwards (titles, which task the agents
 * belong to, whether one now waits on the other) is the leader's to fix.
 *
 * Idempotent: a file converted has no `links`. Pure. Only the loader
 * (`versions1to5.ts`) calls it; nothing at run time knows of it.
 */

import { isRecord, stringsIn } from "../../record.js";
import { taskId } from "../../orchestrationIds.js";
import {
  type GitHubItem,
  gitHubItemUrl,
  linkName,
  parseGitHubItemUrl,
} from "../../github.js";
import { TITLE_LIMIT } from "../../escalationChecks.js";
import { type PlanEdge, taskRef } from "../../plan.js";
import {
  defaultPriority,
  PriorityError,
  resolvePriority,
} from "../../priority.js";
import { withOneOffs } from "../../row.js";
import type { Task } from "../../tasks.js";
import type { TasksFile, ToldTasks } from "../../tasksFile.js";

/** What this file kept a link by: the address of the page it names, an Issue's or a pull request's. */
function pageKey(link: string): string | undefined {
  const item = parseGitHubItemUrl(link);
  return item === undefined ? undefined : gitHubItemUrl(item).toLowerCase();
}

const isPullKey = (key: string): boolean =>
  parseGitHubItemUrl(key)?.kind === "pull";

/** A stored task's links from before, as read from the file. */
interface LegacyLinks {
  readonly links: readonly string[];
  readonly labels: number;
  /** `--under`: pull request key → Issue key. */
  readonly under: ReadonlyMap<string, string>;
}

/** The tasks of `parsed` (the file as read) that kept links the old way, by id. */
function legacyOf(parsed: unknown): Map<number, LegacyLinks> {
  const out = new Map<number, LegacyLinks>();
  const tasks = isRecord(parsed) ? parsed["tasks"] : undefined;
  if (!Array.isArray(tasks)) return out;
  for (const one of tasks) {
    if (!isRecord(one) || typeof one["id"] !== "number") continue;
    if (
      one["links"] === undefined &&
      one["linkLabels"] === undefined &&
      one["relations"] === undefined
    )
      continue;
    const links = stringsIn(one["links"]);
    const labels = isRecord(one["linkLabels"])
      ? Object.keys(one["linkLabels"]).length
      : 0;
    const under = new Map<string, string>();
    const relations = one["relations"];
    if (isRecord(relations) && Array.isArray(relations["under"]))
      for (const each of relations["under"]) {
        if (!isRecord(each)) continue;
        const pr = typeof each["pr"] === "string" ? pageKey(each["pr"]) : "";
        const issue =
          typeof each["issue"] === "string" ? pageKey(each["issue"]) : "";
        if (
          pr !== undefined &&
          issue !== undefined &&
          pr !== "" &&
          issue !== ""
        )
          under.set(pr, issue);
      }
    out.set(one["id"], { links, labels, under });
  }
  return out;
}

/** What the migration did, for the store and the main leader; `said` is for the log: what was converted, then each thing dropped. */
export interface LinkMigration extends ToldTasks {
  /** A line per change, for the main leader (`links_changed`). */
  readonly notices: readonly string[];
}

/**
 * The file (`file`, as `tasksFromJson` read `parsed`) with every task that
 * kept links the old way converted: split into one task per Issue, other
 * links dropped, the pull requests that need GitHub to be placed dropped.
 */
export function withOneIssuePerTask(
  parsed: unknown,
  file: TasksFile,
  now: number,
): LinkMigration {
  const legacy = legacyOf(parsed);
  if (legacy.size === 0) return { file, notices: [], said: [] };
  const notices: string[] = [];
  const dropped: string[] = [];
  let tasks = [...file.tasks];
  let edges = [...file.edges];
  let next = file.nextTask;
  const splitTasks: string[] = [];
  /**
   * Give `task` its Issue and pull requests: an open task with an Issue
   * keeps them (the pull-request sync settles them against GitHub); any
   * other drops them, each said.
   */
  const settle = (
    task: Task,
    issue: GitHubItem | undefined,
    prs: readonly GitHubItem[],
  ) => {
    const keeps = issue !== undefined;
    if (!keeps)
      for (const pr of prs)
        dropped.push(
          `%${String(task.id)}'s pull request ${gitHubItemUrl(pr)} was dropped: the task has no Issue, and which Issue the pull request closes cannot be read without GitHub; the task starts with no pull requests.`,
        );
    return {
      ...task,
      ...(issue === undefined ? {} : { issue }),
      pulls: keeps ? prs : [],
    };
  };
  for (const original of file.tasks) {
    const old = legacy.get(original.id);
    if (old === undefined) continue;
    const ref = `%${String(original.id)}「${original.title}」`;
    const issues: string[] = [];
    const prs: string[] = [];
    const other: string[] = [];
    const items = new Map<string, GitHubItem>();
    for (const link of old.links) {
      const item = parseGitHubItemUrl(link);
      const key = pageKey(link);
      if (item === undefined || key === undefined) {
        other.push(link);
        continue;
      }
      if (!items.has(key)) items.set(key, item);
      const list = isPullKey(key) ? prs : issues;
      if (!list.includes(key)) list.push(key);
    }
    if (other.length > 0) {
      notices.push(
        `- ${ref}: GitHub の Issue・PR でないリンクを外した: ${other.join(" ")}`,
      );
      for (const link of other)
        dropped.push(
          `%${String(original.id)}'s link ${link} was dropped: a task links only its Issue and that Issue's pull requests.`,
        );
    }
    if (old.labels > 0) {
      notices.push(
        `- ${ref}: リンクのラベルを外した (${String(old.labels)} 件)`,
      );
      dropped.push(
        `%${String(original.id)}'s ${String(old.labels)} link label(s) were dropped: links have no labels now.`,
      );
    }
    const item = (key: string) => items.get(key)!;
    // The first Issue stays; each further one is a task of its own.
    const keptPrs = prs.filter((pr) => {
      const under = old.under.get(pr);
      return (
        under === undefined || under === issues[0] || !issues.includes(under)
      );
    });
    let kept = settle(
      { ...original, pulls: [] },
      issues[0] === undefined ? undefined : item(issues[0]),
      keptPrs.map(item),
    );
    if (issues.length === 0 && prs.length > 0)
      notices.push(
        `- ${ref}: Issue がなく PR だけ (${prs.map(linkName).join(", ")}): PR が閉じる Issue は GitHub を読まないと決められないので、PR を外した。このタスクは Issue なし`,
      );
    const made: { task: number; issue: string }[] = [];
    let anchor = original.id;
    for (const issue of issues.slice(1)) {
      const id = taskId(next++);
      const title = [...`${original.title} (${linkName(issue)})`]
        .slice(0, TITLE_LIMIT)
        .join("");
      let priority: number;
      try {
        priority = resolvePriority(tasks, undefined, { after: anchor });
      } catch (error: unknown) {
        if (!(error instanceof PriorityError)) throw error;
        priority = defaultPriority(tasks);
      }
      const task = settle(
        {
          id,
          title,
          rev: 1,
          premiseRev: 1,
          ...(original.estimate === undefined
            ? {}
            : { estimate: original.estimate }),
          ...(original.deadline === undefined
            ? {}
            : { deadline: original.deadline }),
          pulls: [],
          agents: [],
          createdAt: now,
          updatedAt: now,
          priority,
        },
        item(issue),
        prs.filter((pr) => old.under.get(pr) === issue).map(item),
      );
      tasks = [...tasks, task];
      anchor = id;
      const self = taskRef(original.id);
      const copied: PlanEdge[] = file.edges.flatMap((edge) =>
        edge.to === self
          ? { from: edge.from, to: taskRef(id) }
          : edge.from === self
            ? { from: taskRef(id), to: edge.to }
            : [],
      );
      edges = [...edges, ...copied];
      made.push({ task: id, issue });
    }
    if (made.length > 0) {
      kept = { ...kept, rev: kept.rev + 1, premiseRev: kept.premiseRev + 1 };
      notices.push(
        `- ${ref}: ${linkName(issues[0]!)} のまま。${made.map((one) => `%${String(one.task)} に ${linkName(one.issue)}`).join("、")} (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下)`,
      );
      splitTasks.push(
        `%${String(original.id)} split into ${[original.id, ...made.map((one) => one.task)].map((id) => `%${String(id)}`).join(", ")}`,
      );
    }
    tasks = tasks.map((one) =>
      one.id === original.id ? { ...kept, updatedAt: now } : one,
    );
  }
  return {
    file: {
      ...file,
      tasks,
      edges,
      nextTask: next,
      ...(notices.length === 0
        ? {}
        : {
            rows: withOneOffs(file.rows, "links_changed", notices, now),
          }),
    },
    notices,
    said: [
      `a task has one controlling Issue and its pull requests now: ${String(legacy.size)} task(s) converted${splitTasks.length === 0 ? "" : ` (${splitTasks.join("; ")})`}; an open task's pull requests under its Issue are settled against GitHub by the ordinary pull-request sync (the main leader is told).`,
      ...dropped,
    ],
  };
}
