/**
 * What a task links: its Issue and its pull requests, each said once
 * however many URLs name it.
 */

import {
  type GitHubItemId,
  itemId,
  linkId,
  type NamedItem,
} from "../../model/github";
import type { TaskPullWire, TaskWire } from "../../ipc/orchestratorBoard";
import { cardItemsOf } from "../../model/tasks.js";

/**
 * A task's Issue and pull requests, as it shows them: its one controlling
 * Issue (the one it links, else the first; a task links one Issue), any
 * other Issue the data has — an anomaly, said once — and its pull requests,
 * each item once, however many URLs name it; `keys` is every item's
 * identity, for the chips that would say one again.
 */
export function taskItems(task: TaskWire): {
  readonly issue: NamedItem | undefined;
  readonly pulls: readonly TaskPullWire[];
  readonly keys: ReadonlySet<GitHubItemId>;
} {
  const pulls = task.pulls ?? [];
  const keys = new Set(cardItemsOf(task).map(itemId));
  return { issue: task.issue, pulls, keys };
}

/** Links but those naming one of `keys` (`taskItems`): said once. */
export function linksBesides(
  links: readonly string[],
  keys: ReadonlySet<GitHubItemId>,
): readonly string[] {
  const seen = new Set<GitHubItemId>();
  return links.filter((link) => {
    const key = linkId(link);
    if (keys.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
