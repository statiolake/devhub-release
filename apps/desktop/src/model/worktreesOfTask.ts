/**
 * Which folders a task's Agents worked in are the task's own to remove, and why
 * each other stays (`docs/orchestrator.md`, "Completion" and "Deleting a
 * task"): the one rule for a cleanup as it is decided, the same cleanup when it
 * runs, and the person's deletion. Whether a folder is a worktree, and what it
 * holds, is git's to say (`main/shell/finishedWork.ts`).
 */

import { ON_PERSONS_SIDEBAR } from "./doneWorkspace.js";
import type { AgentId } from "./ids.js";
import type { OwnPlaces } from "./sidebarOrder.js";
import { taskMark } from "./orchestrationNumbers.js";
import { folderKey } from "./location.js";
import type { MachineFolder } from "./machineId.js";
import { ordinaryWorkspace } from "./rowOffers.js";
import { placeRan, ranIn } from "./taskAgents.js";
import type { Task } from "./tasks.js";
import type { Workspace } from "./workspace.js";

export interface PlacesNow {
  readonly tasks: readonly Task[];
  readonly openOn: (place: MachineFolder) => Workspace | undefined;
  readonly own: OwnPlaces;
}

export interface PlaceOfTask extends MachineFolder {
  readonly workspace: Workspace | undefined;
  /** Why it is not the task's to remove; undefined: it is. */
  readonly stays: string | undefined;
}

type OfTask = Pick<Task, "id" | "agents">;

export function placeOfTask(
  task: OfTask,
  { machine, root }: MachineFolder,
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
  here: readonly MachineFolder[],
  now: PlacesNow,
): readonly PlaceOfTask[] {
  const places = new Map<string, MachineFolder>();
  const ran = task.agents.flatMap((agent) => placeRan(agent) ?? []);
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
  place: MachineFolder,
  { tasks }: PlacesNow,
): string | undefined {
  const other = tasks.find(
    (one) => one.id !== id && one.agents.some((agent) => ranIn(agent, place)),
  );
  return other === undefined
    ? undefined
    : `ほかのタスク ${taskMark(other.number)} でも使っている`;
}
