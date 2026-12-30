import {
  type GitHubItemId,
  itemId,
  linkId,
  type NamedItem,
} from "../../model/github";
import type { TaskPullWire, TaskWire } from "../../ipc/orchestratorBoard";
import { cardItemsOf } from "../../model/tasks.js";

/**
 * A task's Issue and pull requests, as it shows them; `keys` is every item's
 * identity, for the chips that would say one again.
 *
 * The rule is `docs/orchestrator.md`, "Issue and pull request rows".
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

/** What names one of `keys` (`taskItems`) is shown already. */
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
