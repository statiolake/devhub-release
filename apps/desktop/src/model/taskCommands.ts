/**
 * The extensions' task entries (`command.task`, `docs/extensions.md`,
 * "Task entries"): which are offered on a task, and the context their
 * subcommand runs with. One function decides both, for the popover's action
 * area (the shell) and the command line and the run (main), so the entry shown is
 * the entry that runs, on the same task.
 */

import { type GitHubItem, gitHubItemUrl, repositoryName } from "./github.js";
import type { TaskCommandContext } from "../../../../packages/extension-api/devhub.js";
import type { TaskWire } from "../ipc/orchestratorBoard.js";
import type { WorkspaceId } from "./ids.js";
import { type OpenWorkspace, workspaceOfTaskAgent } from "./taskPlaces.js";
import type { TaskCommandsWire } from "../ipc/extensionCommands.js";
import type { TaskEntryManifest } from "./extensions/manifest.js";

/** An entry offered on a task: its extension's, run with `context`. */
export interface TaskCommandOffer {
  readonly repository: string;
  readonly entry: TaskEntryManifest;
}

/**
 * The context a task entry runs with: the task's ids, its Workspace the one
 * of its first Agent (oldest bound first) whose Workspace is open — what
 * the popover's `t` goes to. The task is read as the board has it: its
 * Issue and pull requests with GitHub's reading, its Agents where they are
 * now, neither of which its record (`Task`) says.
 */
export function taskCommandContext(
  task: Pick<TaskWire, "id" | "agents" | "issue" | "pulls">,
  workspaces: readonly OpenWorkspace[],
): TaskCommandContext {
  let workspace: WorkspaceId | undefined;
  for (const agent of task.agents) {
    workspace = workspaceOfTaskAgent(agent, workspaces);
    if (workspace !== undefined) break;
  }
  const item = (one: GitHubItem) => ({
    repo: repositoryName(one),
    number: one.number,
    url: gitHubItemUrl(one),
  });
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
  context: TaskCommandContext,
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
  context: TaskCommandContext,
): readonly TaskCommandOffer[] {
  return extensions.flatMap((extension) =>
    extension.entries
      .filter((entry) => taskEntryHolds(entry, context))
      .map((entry) => ({ repository: extension.repository, entry })),
  );
}
