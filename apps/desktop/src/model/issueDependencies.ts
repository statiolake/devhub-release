/**
 * The plan's task dependencies and GitHub's Issue dependencies ("blocked by"),
 * kept as one graph both ways: `docs/orchestrator.md`, "Dependencies and
 * GitHub's blocked-by: one graph", has when, the merge, and what is not
 * imported. An edge to a closed blocker that stands on both sides stays as it
 * is.
 *
 * Pure: what to do is returned; the service does it in one store transaction.
 */

import type { SyncTrouble } from "./condition.js";
import {
  isItemOpen,
  type GitHubItemId,
  type KnownItem,
  itemsById,
} from "./github.js";
import { controllingIssue } from "./cardTree.js";
import type { TaskId } from "./ids.js";
import { isTaskRef, taskRef, type PlanEdge } from "./plan.js";
import type { Task } from "./tasks.js";

/** `blocked` is blocked by `blocker`: by id. */
export interface IssuePair {
  readonly blocked: GitHubItemId;
  readonly blocker: GitHubItemId;
  /**
   * The blocker's task left the plan while GitHub kept the pair. An edge put
   * back in the plan is written as new.
   */
  readonly left?: true;
}

/** Undefined: an end of the edge has no Issue. */
export function pairOfEdge(
  { from, to }: PlanEdge,
  issueOf: (end: PlanEdge["to"]) => GitHubItemId | undefined,
): IssuePair | undefined {
  const blocked = issueOf(to);
  const blocker = issueOf(from);
  return blocked === undefined || blocker === undefined
    ? undefined
    : { blocked, blocker };
}

export interface DependencySyncInput {
  readonly tasks: readonly Pick<Task, "id" | "issue">[];
  /** The plan's edges (gates' ones are not read). */
  readonly edges: readonly PlanEdge[];
  /** Each Issue whose blocked-by list GitHub gave in full: its blockers. */
  readonly github: ReadonlyMap<
    GitHubItemId,
    NonNullable<KnownItem["blockedBy"]>
  >;
  /** The pairs known on both sides when last seen (the provenance). */
  readonly synced: readonly IssuePair[];
  /** Issues not judged now (a write of ours on them not read back yet). */
  readonly settling?: ReadonlySet<GitHubItemId>;
}

export interface DependencySyncPlan {
  readonly addEdges: readonly PlanEdge[];
  readonly removeEdges: readonly PlanEdge[];
  /** A blocker Issue no task links, with the task it blocks. */
  readonly untrackedBlockers: readonly Extract<
    SyncTrouble,
    { kind: "untracked" }
  >[];
  /** Pairs to put on GitHub (`addBlockedBy`), and to take off. */
  readonly writeAdd: readonly IssuePair[];
  readonly writeRemove: readonly IssuePair[];
  /** The provenance once all of it is done (a failed write is taken out). */
  readonly synced: readonly IssuePair[];
}

export function pairKey(pair: IssuePair): string {
  return `${pair.blocked} ${pair.blocker}`;
}

export function planDependencySync(
  input: DependencySyncInput,
): DependencySyncPlan {
  const taskOf = new Map<GitHubItemId, TaskId>();
  const issueOf = new Map<TaskId, GitHubItemId>();
  for (const one of input.tasks) {
    const issue = controllingIssue(one);
    if (issue === undefined) continue;
    taskOf.set(issue, one.id);
    issueOf.set(one.id, issue);
  }
  const synced = new Set(
    input.synced.filter((one) => one.left !== true).map(pairKey),
  );
  const left = new Set(
    input.synced.filter((one) => one.left === true).map(pairKey),
  );
  const next = new Map(input.synced.map((one) => [pairKey(one), one]));
  // DevHub's side: blocked Issue → its blockers' Issues, from task edges.
  const devhub = new Map<GitHubItemId, Set<GitHubItemId>>();
  for (const edge of input.edges) {
    const pair = pairOfEdge(edge, (end) =>
      isTaskRef(end) ? issueOf.get(end.id) : undefined,
    );
    if (pair === undefined) continue;
    const { blocked, blocker } = pair;
    const set = devhub.get(blocked) ?? new Set<GitHubItemId>();
    set.add(blocker);
    devhub.set(blocked, set);
  }
  const addEdges: PlanEdge[] = [];
  const removeEdges: PlanEdge[] = [];
  const untrackedBlockers: DependencySyncPlan["untrackedBlockers"][number][] =
    [];
  const writeAdd: IssuePair[] = [];
  const writeRemove: IssuePair[] = [];
  for (const [blocked, blockers] of input.github) {
    const taskId = taskOf.get(blocked);
    if (taskId === undefined || input.settling?.has(blocked) === true) continue;
    const onGitHub = itemsById(blockers);
    const onDevhub = devhub.get(blocked) ?? new Set<GitHubItemId>();
    const all = new Set([
      ...onGitHub.keys(),
      ...onDevhub,
      ...input.synced
        .filter((one) => one.blocked === blocked)
        .map((one) => one.blocker),
    ]);
    for (const blocker of all) {
      const pair = { blocked, blocker };
      const key = pairKey(pair);
      const inGitHub = onGitHub.has(blocker);
      const inDevhub = onDevhub.has(blocker);
      const before = synced.has(key);
      if (inGitHub && inDevhub) next.set(key, pair);
      else if (inGitHub) {
        // Its task done or gone: the node left DevHub's plan, not the edge.
        if (left.has(key) || (before && !taskOf.has(blocker))) {
          next.set(key, { ...pair, left: true });
          continue;
        }
        if (before) {
          writeRemove.push(pair);
          next.delete(key);
          continue;
        }
        const found = onGitHub.get(blocker)!;
        if (!isItemOpen(found.state)) continue;
        const from = taskOf.get(blocker);
        if (from === undefined) {
          untrackedBlockers.push({
            kind: "untracked",
            blocker,
            beforeId: taskId,
          });
          continue;
        }
        addEdges.push({ from: taskRef(from), to: taskRef(taskId) });
        next.set(key, pair);
      } else if (inDevhub) {
        if (before) {
          const from = taskOf.get(blocker)!;
          removeEdges.push({ from: taskRef(from), to: taskRef(taskId) });
          next.delete(key);
        } else {
          writeAdd.push(pair);
          next.set(key, pair);
        }
      } else next.delete(key);
    }
  }
  // A pair whose blocked Issue no open task links is forgotten.
  for (const [key, pair] of next)
    if (!taskOf.has(pair.blocked)) next.delete(key);
  return {
    addEdges,
    removeEdges,
    untrackedBlockers,
    writeAdd,
    writeRemove,
    synced: [...next.values()],
  };
}
