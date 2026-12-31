/**
 * The extensions' task entries (`docs/extensions.md`, "Task entries"): one
 * function decides which are offered and what each runs with, for the shell and
 * main alike, so the entry shown is the entry that runs, on the same task.
 */

import type { ExtensionKey } from "./extensionKey.js";
import type { Task } from "./tasks.js";
import { type GitHubItem, gitHubItemUrl, repositoryName } from "./github.js";
import type { TaskCommandContext } from "../../../../packages/extension-api/devhub.js";
import type { WorkspaceId } from "./ids.js";
import type {
  TaskEntryManifest,
  ExtensionEntries,
} from "./extensions/manifest.js";

export interface TaskCommandOffer {
  readonly repository: ExtensionKey;
  readonly entry: TaskEntryManifest;
}

export function taskCommandContext(
  task: Pick<Task, "number" | "issue"> & Partial<Pick<Task, "pulls">>,
  workspaceId: WorkspaceId | undefined,
): TaskCommandContext {
  const item = (one: GitHubItem) => ({
    repo: repositoryName(one),
    number: one.number,
    url: gitHubItemUrl(one),
  });
  return {
    task: {
      number: task.number,
      ...(workspaceId === undefined ? {} : { workspace: workspaceId }),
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

export type ExtensionTaskEntries = ExtensionEntries<TaskEntryManifest>;
