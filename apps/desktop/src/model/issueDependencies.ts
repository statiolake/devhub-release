/**
 * The plan's task dependencies and GitHub's Issue dependencies ("blocked
 * by"), kept as one graph both ways (`docs/orchestrator.md`, "Dependencies
 * and GitHub's blocked-by: one graph"). A task links one Issue at most, so an edge
 * between two tasks with an Issue each is a pair of Issues, and the other
 * way round.
 *
 * **An edge stands when either side has it**, merged against what both had
 * the last time they were seen to agree — the sync's provenance
 * (`TasksFile.issueDependencies`, `synced` here), pair by pair:
 *
 * | GitHub | DevHub | in sync before | so                                       |
 * |--------|--------|----------------|------------------------------------------|
 * | yes    | yes    | —              | agreed: recorded as synced               |
 * | yes    | no     | no             | GitHub's new one: the edge is added      |
 * | yes    | no     | yes            | DevHub took it off: removed on GitHub    |
 * | no     | yes    | no             | DevHub's new one: written to GitHub      |
 * | no     | yes    | yes            | GitHub took it off: the edge is removed  |
 * | no     | no     | yes            | gone on both: forgotten                  |
 *
 * So a removal crosses only an edge that was known on both sides, and
 * nothing written comes back as a change of the other side (no ping-pong).
 *
 * Only an Issue whose blocked-by list GitHub gave in full is judged; the
 * others wait for a reading. A **closed blocker** blocks nothing: it is
 * never imported (no edge, no task); an edge to it that stands on both
 * sides stays as it is. A blocker whose task is done (or dropped) left the
 * plan with its edges: that is not a removal, and GitHub keeps the pair;
 * nor is it imported again (the pair is kept as `left`) — a task dropped
 * by hand is not imported again on the next reading. A blocker without a
 * task is reported for the leader to link explicitly.
 *
 * Pure: what to do is returned; the service does it in one store
 * transaction and one GitHub request.
 */

import type { TaskId } from "./orchestrationIds.js";
import { taskRef, type PlanEdge } from "./plan.js";

/** `blocked` is blocked by `blocker`: Issue keys (`gitHubItemKey`). */
export interface IssuePair {
  readonly blocked: string;
  readonly blocker: string;
  /**
   * In the provenance: the blocker's task left the plan (done, dropped)
   * while GitHub kept the pair. Not imported again (that would make the
   * task again on every reading), not removed from GitHub; forgotten once
   * GitHub drops it, and an edge put back in the plan is written as new.
   */
  readonly left?: true;
}

/** One blocker of an Issue, as GitHub gave it. */
export interface GitHubBlocker {
  readonly key: string;
  readonly open: boolean;
  readonly title?: string;
}

export interface DependencySyncInput {
  /** The open tasks, each with its Issue's key when it links one. */
  readonly tasks: readonly { readonly id: TaskId; readonly issue?: string }[];
  /** The plan's edges (gates' ones are not read). */
  readonly edges: readonly PlanEdge[];
  /** Each Issue whose blocked-by list GitHub gave in full: its blockers. */
  readonly github: ReadonlyMap<string, readonly GitHubBlocker[]>;
  /** The pairs known on both sides when last seen (the provenance). */
  readonly synced: readonly IssuePair[];
  /** Issues not judged now (a write of ours on them not read back yet). */
  readonly settling?: ReadonlySet<string>;
}

export interface DependencySyncPlan {
  readonly addEdges: readonly PlanEdge[];
  readonly removeEdges: readonly PlanEdge[];
  /** A blocker Issue no task links, with the task it blocks. */
  readonly untrackedBlockers: readonly {
    readonly issue: string;
    readonly title?: string;
    readonly before: number;
  }[];
  /** Pairs to put on GitHub (`addBlockedBy`), and to take off. */
  readonly writeAdd: readonly IssuePair[];
  readonly writeRemove: readonly IssuePair[];
  /** The provenance once all of it is done (a failed write is taken out). */
  readonly synced: readonly IssuePair[];
}

export function pairKey(pair: IssuePair): string {
  return `${pair.blocked} ${pair.blocker}`;
}

/** What to do to bring the two sides together. */
export function planDependencySync(
  input: DependencySyncInput,
): DependencySyncPlan {
  const taskOf = new Map<string, TaskId>();
  const issueOf = new Map<number, string>();
  for (const one of input.tasks)
    if (one.issue !== undefined) {
      taskOf.set(one.issue, one.id);
      issueOf.set(one.id, one.issue);
    }
  const synced = new Set(
    input.synced.filter((one) => one.left !== true).map(pairKey),
  );
  const left = new Set(
    input.synced.filter((one) => one.left === true).map(pairKey),
  );
  const next = new Map(input.synced.map((one) => [pairKey(one), one]));
  // DevHub's side: blocked Issue → its blockers' Issues, from task edges.
  const devhub = new Map<string, Set<string>>();
  for (const edge of input.edges) {
    if (!edge.from.startsWith("t") || !edge.to.startsWith("t")) continue;
    const blocked = issueOf.get(Number(edge.to.slice(1)));
    const blocker = issueOf.get(Number(edge.from.slice(1)));
    if (blocked === undefined || blocker === undefined) continue;
    const set = devhub.get(blocked) ?? new Set<string>();
    set.add(blocker);
    devhub.set(blocked, set);
  }
  const addEdges: PlanEdge[] = [];
  const removeEdges: PlanEdge[] = [];
  const untrackedBlockers: { issue: string; title?: string; before: number }[] =
    [];
  const writeAdd: IssuePair[] = [];
  const writeRemove: IssuePair[] = [];
  for (const [blocked, blockers] of input.github) {
    const task = taskOf.get(blocked);
    if (task === undefined || input.settling?.has(blocked) === true) continue;
    const onGitHub = new Map(blockers.map((one) => [one.key, one]));
    const onDevhub = devhub.get(blocked) ?? new Set<string>();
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
        if (!found.open) continue;
        const from = taskOf.get(blocker);
        if (from === undefined) {
          untrackedBlockers.push({
            issue: blocker,
            ...(found.title === undefined ? {} : { title: found.title }),
            before: task,
          });
          continue;
        }
        addEdges.push({ from: taskRef(from), to: taskRef(task) });
        next.set(key, pair);
      } else if (inDevhub) {
        if (before) {
          const from = taskOf.get(blocker)!;
          removeEdges.push({ from: taskRef(from), to: taskRef(task) });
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
