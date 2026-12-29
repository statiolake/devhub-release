/**
 * Which folders a task's Agents worked in are the task's own to remove, and
 * why each other stays (`docs/orchestrator.md`, "Completion" and "Deleting a
 * task"). A removal follows from it, so there is this one rule for every road
 * to it: a cleanup as it is decided, the same cleanup when it runs, and the
 * person's deletion. Whether a folder is a worktree, and what it holds, is
 * git's to say (`main/shell/finishedWork.ts`).
 */

import { ON_PERSONS_SIDEBAR } from "./doneWorkspace.js";
import type { AgentId } from "./ids.js";
import type { OwnPlaces } from "./sidebarOrder.js";
import { taskMark } from "./orchestrationIds.js";
import { folderKey } from "./location.js";
import type { MachineId } from "./machineId.js";
import { ordinaryWorkspace } from "./rowOffers.js";
import { machineRanOn, ranIn } from "./taskAgents.js";
import type { Task } from "./tasks.js";
import type { Workspace } from "./workspace.js";

/** A folder of a machine. */
export interface Place {
  readonly machine: MachineId;
  readonly root: string;
}

/** What the rule is held against, as it is now. */
export interface PlacesNow {
  readonly tasks: readonly Task[];
  /** The Workspace open on a folder. */
  readonly openOn: (place: Place) => Workspace | undefined;
  /** DevHub's own: Scratch and the Orchestrator's. */
  readonly own: OwnPlaces;
}

/** A folder an Agent of the task was in. */
export interface PlaceOfTask extends Place {
  /** The Workspace open on it now. */
  readonly workspace: Workspace | undefined;
  /** Why it is not the task's to remove; undefined: it is. */
  readonly stays: string | undefined;
}

type OfTask = Pick<Task, "id" | "agents">;

/** Whether `place` is `task`'s own to remove, or why it stays. */
export function placeOfTask(
  task: OfTask,
  { machine, root }: Place,
  now: PlacesNow,
): PlaceOfTask {
  const workspace = now.openOn({ machine, root });
  return {
    machine,
    root,
    workspace,
    stays:
      (workspace === undefined
        ? undefined
        : heldByWorkspace(task, workspace, now)) ??
      heldByTask(task, { machine, root }, now),
  };
}

/**
 * The folders `task`'s Agents are in (`here`: the Workspaces) and those they
 * ran in, each once.
 */
export function placesOfTask(
  task: OfTask,
  here: readonly Place[],
  now: PlacesNow,
): readonly PlaceOfTask[] {
  const places = new Map<string, Place>();
  const ran = task.agents.flatMap((agent) =>
    agent.folder === undefined
      ? []
      : [{ machine: machineRanOn(agent), root: agent.folder }],
  );
  for (const { machine, root } of [...here, ...ran]) {
    const key = folderKey(machine, root);
    if (!places.has(key)) places.set(key, { machine, root });
  }
  return [...places.values()].map((place) => placeOfTask(task, place, now));
}

function heldByWorkspace(
  { agents }: OfTask,
  workspace: Workspace,
  { own }: PlacesNow,
): string | undefined {
  if (!workspace.managed) return "マスターのワークスペース";
  if (!ordinaryWorkspace(workspace.id, own)) return "DevHub のワークスペース";
  if (workspace.pinned) return ON_PERSONS_SIDEBAR;
  const ours = new Set<AgentId>(agents.map((one) => one.agentId));
  return workspace.agents.every((one) => ours.has(one.id))
    ? undefined
    : "ほかのエージェントもいる";
}

function heldByTask(
  { id }: OfTask,
  { machine, root }: Place,
  { tasks }: PlacesNow,
): string | undefined {
  const other = tasks.find(
    (one) =>
      one.id !== id && one.agents.some((agent) => ranIn(agent, machine, root)),
  );
  return other === undefined
    ? undefined
    : `ほかのタスク ${taskMark(other.id)} でも使っている`;
}
