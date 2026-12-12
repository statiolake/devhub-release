/**
 * The extensions' task entries (`command.task`, `docs/editor-extensions.md`,
 * "Task entries"): which are offered on a task, and the context their
 * subcommand runs with. One function decides both, for the popover's action
 * area (the shell) and the command line and the run (main), so the entry shown is
 * the entry that runs, on the same task.
 */

import type { TaskAgentWire, TaskWire } from "../ipc/contract.js";
import type {
  TaskCommandContextWire,
  TaskCommandsWire,
  TaskEntryManifest,
} from "../ipc/extensionManifest.js";

/** An entry offered on a task: its extension's, run with `context`. */
export interface TaskCommandOffer {
  readonly repository: string;
  readonly entry: TaskEntryManifest;
}

/**
 * The context a task entry runs with: the task's ids, its Workspace the one
 * of its first Agent (oldest bound first) whose Workspace is open — what
 * the popover's `t` goes to.
 */
export function taskCommandContext(
  task: Pick<TaskWire, "id" | "agents" | "issue" | "pulls">,
  workspaceOf: (agent: TaskAgentWire) => string | undefined,
): TaskCommandContextWire {
  let workspace: string | undefined;
  for (const agent of task.agents) {
    workspace = workspaceOf(agent);
    if (workspace !== undefined) break;
  }
  const item = (one: {
    readonly repo: string;
    readonly number: number;
    readonly url: string;
  }) => ({ repo: one.repo, number: one.number, url: one.url });
  return {
    task: {
      id: task.id,
      ...(workspace === undefined ? {} : { workspace }),
      ...(task.issue === undefined ? {} : { issue: item(task.issue) }),
      prs: (task.pulls ?? []).map(item),
    },
  };
}

/** Whether an entry's `when` holds for the task: absent, always. */
export function taskEntryHolds(
  entry: TaskEntryManifest,
  context: TaskCommandContextWire,
): boolean {
  switch (entry.when?.taskHas) {
    case undefined:
      return true;
    case "workspace":
      return context.task.workspace !== undefined;
    case "pr":
      return context.task.prs.length > 0;
  }
}

/**
 * The entries offered on a task, in the extensions' order and each
 * manifest's: one whose `when` does not hold is left out (hidden, not
 * greyed). DevHub's own actions come before them, drawn by the caller.
 */
export function taskCommandOffers(
  extensions: readonly TaskCommandsWire[],
  context: TaskCommandContextWire,
): readonly TaskCommandOffer[] {
  return extensions.flatMap((extension) =>
    extension.entries
      .filter((entry) => taskEntryHolds(entry, context))
      .map((entry) => ({ repository: extension.repository, entry })),
  );
}

/**
 * The open Workspace a task's Agent is in: the one listing it, else the
 * one it was bound in (`TaskAgentWire.workspaceId`) while that is open.
 */
export function workspaceOfTaskAgent(
  agent: Pick<TaskAgentWire, "agentId" | "workspaceId">,
  workspaces: readonly {
    readonly id: string;
    readonly agents: readonly { readonly id: string }[];
  }[],
): string | undefined {
  return (
    workspaces.find((one) => one.agents.some((it) => it.id === agent.agentId))
      ?.id ?? workspaces.find((one) => one.id === agent.workspaceId)?.id
  );
}
