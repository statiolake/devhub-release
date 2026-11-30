/**
 * A task links one GitHub Issue at most (`checkOneIssue`, `docs/orchestrator.md`,
 * "One Issue per task"). A tasks file from before that rule may hold a task
 * linking several: it is split on load, once, into one task per Issue
 * (`withOneIssuePerTask`), and the main leader is told what was made.
 *
 * The rule of the split, for a task T linking Issues I1 … In (in link order):
 *
 * - **T keeps I1** and everything that is not another Issue's: its agents,
 *   its escalations, its queued start, its pin, its request, its scope, the
 *   pull requests at the top or under I1.
 * - **Each further Ik becomes a task of its own**, Nk: titled
 *   「<T's title> (<owner/repo#n>)」, linking Ik and the pull requests put
 *   under Ik by hand (`--under`, which move with it: their relation and
 *   labels too). No agent, escalation, scope (two copies of one scope would
 *   only conflict) or start of T's.
 * - **Its place in the plan is T's**: Nk comes after everything T comes after
 *   (tasks and gates alike) and before everything that comes after T — the
 *   work the split Issue held up is still held up by it. T and Nk are not
 *   ordered between themselves. T's deadline is copied, so Nk is placed.
 * - **Its priority is just below T's** (N2 right under T, N3 under N2, …),
 *   above the next task down; with no number left between them, below
 *   every open task.
 *
 * What is right afterwards (titles, which task the pull requests and agents
 * belong to, whether one now waits on the other) is the main leader's to
 * fix: it is told the list.
 *
 * Idempotent: a file it has split has no task with two Issues. Pure.
 */

import { cardKey, isPullKey } from "./cardTree.js";
import { TITLE_LIMIT } from "./escalations.js";
import { taskRef, type PlanEdge } from "./plan.js";
import { PriorityError, defaultPriority, resolvePriority } from "./priority.js";
import type { Task, TasksFile } from "./tasks.js";

/** One task split: the task, and each task made, with the Issue it took. */
export interface IssueSplit {
  readonly task: number;
  readonly title: string;
  readonly kept: string;
  readonly made: readonly { readonly task: number; readonly issue: string }[];
}

/** A task's Issues, by key, in the order it links them. */
function issueKeys(task: Task): string[] {
  const keys: string[] = [];
  for (const link of task.links) {
    const key = cardKey(link);
    if (key !== undefined && !isPullKey(key) && !keys.includes(key))
      keys.push(key);
  }
  return keys;
}

/** `owner/repo#n` of an Issue key. */
function shortName(key: string): string {
  const match = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)$/u.exec(key);
  return match === null ? key : `${match[1]!}#${match[2]!}`;
}

/** The file with every task linking several Issues split, and what was split. */
export function withOneIssuePerTask(
  file: TasksFile,
  now: number,
): { readonly file: TasksFile; readonly splits: readonly IssueSplit[] } {
  const splits: IssueSplit[] = [];
  let tasks = [...file.tasks];
  let edges = [...file.edges];
  let next = file.nextTask;
  for (const original of file.tasks) {
    if (original.done !== undefined) continue;
    const issues = issueKeys(original);
    if (issues.length < 2) continue;
    const relations = original.relations ?? { under: [], notUnder: [] };
    const made: { task: number; issue: string }[] = [];
    let kept: Task = original;
    let anchor = original.id;
    for (const issue of issues.slice(1)) {
      const prs = new Set(
        relations.under
          .filter((one) => one.issue === issue)
          .map((one) => one.pr),
      );
      const moves = (link: string) => {
        const key = cardKey(link);
        return key !== undefined && (key === issue || prs.has(key));
      };
      const links = kept.links.filter(moves);
      const labels = Object.fromEntries(
        Object.entries(kept.linkLabels ?? {}).filter(([link]) => moves(link)),
      );
      const keptLabels = Object.fromEntries(
        Object.entries(kept.linkLabels ?? {}).filter(([link]) => !moves(link)),
      );
      const own = {
        under: relations.under.filter((one) => one.issue === issue),
        notUnder: relations.notUnder.filter((one) => one.issue === issue),
      };
      const { linkLabels: _labels, relations: _relations, ...keptRest } = kept;
      const keptRelations = {
        under: (kept.relations?.under ?? []).filter(
          (one) => one.issue !== issue,
        ),
        notUnder: (kept.relations?.notUnder ?? []).filter(
          (one) => one.issue !== issue,
        ),
      };
      kept = {
        ...keptRest,
        links: kept.links.filter((link) => !moves(link)),
        ...(Object.keys(keptLabels).length === 0
          ? {}
          : { linkLabels: keptLabels }),
        ...(keptRelations.under.length === 0 &&
        keptRelations.notUnder.length === 0
          ? {}
          : { relations: keptRelations }),
      };
      const id = next++;
      const title = [...`${original.title} (${shortName(issue)})`]
        .slice(0, TITLE_LIMIT)
        .join("");
      let priority: number;
      try {
        priority = resolvePriority(tasks, undefined, { after: anchor });
      } catch (error: unknown) {
        if (!(error instanceof PriorityError)) throw error;
        priority = defaultPriority(tasks);
      }
      const task: Task = {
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
        links,
        ...(Object.keys(labels).length === 0 ? {} : { linkLabels: labels }),
        ...(own.under.length === 0 && own.notUnder.length === 0
          ? {}
          : { relations: own }),
        agents: [],
        createdAt: now,
        updatedAt: now,
        priority,
      };
      tasks = [...tasks, task];
      anchor = id;
      const self = taskRef(original.id);
      const copied: PlanEdge[] = file.edges.flatMap((edge) =>
        edge.to === self
          ? [{ from: edge.from, to: taskRef(id) }]
          : edge.from === self
            ? [{ from: taskRef(id), to: edge.to }]
            : [],
      );
      edges = [...edges, ...copied];
      made.push({ task: id, issue });
    }
    tasks = tasks.map((one) =>
      one.id === original.id
        ? { ...kept, rev: kept.rev + 1, updatedAt: now }
        : one,
    );
    splits.push({
      task: original.id,
      title: original.title,
      kept: issues[0]!,
      made,
    });
  }
  if (splits.length === 0) return { file, splits };
  return { file: { ...file, tasks, edges, nextTask: next }, splits };
}

/** The list the main leader is told: a line per task split. */
export function issueSplitLines(splits: readonly IssueSplit[]): string[] {
  return splits.map(
    (one) =>
      `- %${String(one.task)}「${one.title}」: ${shortName(one.kept)} のまま。${one.made.map((made) => `%${String(made.task)} に ${shortName(made.issue)}`).join("、")}`,
  );
}
