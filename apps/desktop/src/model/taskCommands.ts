/**
 * The extensions' task entries (`command.task`, `docs/extensions.md`,
 * "Task entries"): which are offered on a task, and the context their
 * subcommand runs with. One function decides both, for the popover's action
 * area (the shell) and the command line and the run (main), so the entry shown is
 * the entry that runs, on the same task.
 */

import { type GitHubItem, gitHubItemUrl, repositoryName } from "./github.js";
import type { TaskCommandContext } from "../../../../packages/extension-api/devhub.js";
import type { TaskId } from "./orchestrationIds.js";
import type { WorkspaceId } from "./ids.js";
import type { TaskEntryManifest } from "./extensions/manifest.js";

/** An entry offered on a task: its extension's, run with `context`. */
export interface TaskCommandOffer {
  readonly repository: string;
  readonly entry: TaskEntryManifest;
}

/**
 * The context a task entry runs with: the task's id, the Workspace it is
 * worked in (`workspaceOfTask`), and its Issue and pull requests.
 */
export function taskCommandContext(
  task: {
    readonly id: TaskId;
    readonly issue?: GitHubItem | undefined;
    readonly pulls?: readonly GitHubItem[] | undefined;
  },
  workspace: WorkspaceId | undefined,
): TaskCommandContext {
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

/** What the task lacks of an entry's `when`, in words; undefined: nothing, so the entry is offered on it. */
export function taskEntryLacks(
  entry: TaskEntryManifest,
  context: TaskCommandContext,
): string | undefined {
  switch (entry.when?.taskHas) {
    case undefined:
      return undefined;
    case "workspace":
      return context.task.workspace === undefined
        ? "開いているワークスペース"
        : undefined;
    case "pr":
      return context.task.prs.length === 0 ? "pull request" : undefined;
  }
}

/**
 * The entries offered on a task, in the extensions' order and each
 * manifest's: one whose `when` does not hold is left out (hidden, not
 * greyed). DevHub's own actions come before them, drawn by the caller.
 */
export function taskCommandOffers(
  extensions: readonly ExtensionTaskEntries[],
  context: TaskCommandContext,
): readonly TaskCommandOffer[] {
  return extensions.flatMap((extension) =>
    extension.entries
      .filter((entry) => taskEntryLacks(entry, context) === undefined)
      .map((entry) => ({ repository: extension.repository, entry })),
  );
}

/** One enabled extension's task entries, as the shell offers them. */
export interface ExtensionTaskEntries {
  readonly repository: string;
  readonly entries: readonly TaskEntryManifest[];
}
