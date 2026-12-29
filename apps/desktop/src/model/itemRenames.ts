/**
 * What the file keeps of an Issue or a pull request, under the name GitHub
 * gives it now. A repository renamed, or an Issue transferred, leaves the
 * links written before under a name GitHub answers with another
 * (`GitHubItemId`): every one kept is written anew under that, so one item has one
 * name in the file, and a task found by either is the same task. The person's
 * and the agents' own words keep what they said.
 *
 * Pure.
 */

import {
  type GitHubItem,
  type GitHubItemId,
  distinctItems,
  gitHubItemUrl,
  issueName,
  itemId,
} from "./github.js";
import { mapped } from "./mapped.js";
import type { Condition } from "./condition.js";
import type { SuppressedEvent, EventSuppression } from "./escalationKinds.js";
import type { GateTerm } from "./gateTerms.js";
import { taskMark } from "./orchestrationIds.js";
import type { Task } from "./tasks.js";
import { withConditions, type TasksFile, type ToldTasks } from "./tasksFile.js";

/** Each name GitHub answered with another: the item by its name now. */
export type ItemNames = ReadonlyMap<GitHubItemId, GitHubItem>;

/** `item`, by the name GitHub gives it now, where it said one. */
export function itemNow(names: ItemNames, item: GitHubItem): GitHubItem {
  return names.get(itemId(item)) ?? item;
}

/** The marks of `one` with each item in them as `now` names it: themselves when none changed. */
function marksNow(
  one: Condition,
  now: (id: GitHubItemId) => GitHubItemId,
): Condition["marks"] {
  const cardNow = <M extends { readonly card: GitHubItemId }>(marks: M): M => {
    const card = now(marks.card);
    return card === marks.card ? marks : { ...marks, card };
  };
  switch (one.kind) {
    case "review_comments":
    case "comment":
    case "conflict":
    case "issue_closed":
    case "review_approved":
    case "changes_requested":
      return now(one.marks);
    case "ci_failing":
    case "mention":
    case "pr_closed":
      return cardNow(one.marks);
    case "pr_under_closed_issue": {
      const marks = cardNow(one.marks);
      const issue = now(marks.issue);
      return issue === marks.issue ? marks : { ...marks, issue };
    }
    case "cards_closed":
      return mapped(one.marks, cardNow);
    case "shared_issue": {
      const issue = now(one.marks.issue);
      return issue === one.marks.issue ? one.marks : { ...one.marks, issue };
    }
    case "dependency_sync": {
      if (one.marks.kind !== "untracked") return one.marks;
      const blocker = now(one.marks.blocker);
      return blocker === one.marks.blocker
        ? one.marks
        : { ...one.marks, blocker };
    }
    case "shared_cause": {
      if (one.marks.kind !== "card") return one.marks;
      const key = now(one.marks.key);
      return key === one.marks.key ? one.marks : { ...one.marks, key };
    }
    default:
      return one.marks;
  }
}

/** `file` with every item `names` names written under its name now, and a line for each task's link that changed; itself when none did. */
export function withItemsRenamed(file: TasksFile, names: ItemNames): ToldTasks {
  if (names.size === 0) return { file, said: [] };
  const present = (item: GitHubItem) => itemNow(names, item);
  const idNow = <Id extends GitHubItemId | "">(id: Id): Id | GitHubItemId => {
    const now = id === "" ? undefined : names.get(id);
    return now === undefined ? id : itemId(now);
  };
  const mute = <M extends EventSuppression>(one: M): M => {
    const subject = idNow(one.subject);
    return subject === one.subject ? one : { ...one, subject };
  };

  const said: string[] = [];
  const task = (one: Task): Task => {
    const told = (item: GitHubItem): GitHubItem => {
      const now = present(item);
      if (now !== item)
        said.push(
          `- ${taskMark(one.id)} 「${one.title}」: ${issueName(item)} は GitHub で ${issueName(now)} になっているので、リンクを ${gitHubItemUrl(now)} に書き換えた`,
        );
      return now;
    };
    const issue = one.issue === undefined ? undefined : told(one.issue);
    // Linked by both of its names: one pull request, once.
    const renamed = mapped(one.pulls, told);
    const pulls = renamed === one.pulls ? one.pulls : distinctItems(renamed);
    const suppressed: readonly SuppressedEvent[] | undefined =
      one.suppressed && mapped(one.suppressed, mute);
    const failedActs =
      one.failedActs &&
      mapped(one.failedActs, (act) => {
        const card = act.card && idNow(act.card);
        return card === act.card ? act : { ...act, card };
      });
    return issue === one.issue &&
      pulls.every((pull, at) => pull === one.pulls[at]) &&
      suppressed === one.suppressed &&
      failedActs === one.failedActs
      ? one
      : {
          ...one,
          ...(issue === undefined ? {} : { issue }),
          pulls,
          ...(suppressed === undefined ? {} : { suppressed }),
          ...(failedActs === undefined ? {} : { failedActs }),
        };
  };
  const term = (one: GateTerm): GateTerm => {
    if (one.kind !== "changed") return one;
    const item = present(one.item);
    return item === one.item ? one : { ...one, item };
  };
  const condition = <C extends Condition>(one: C): C => {
    const about = one.subject;
    const key = about.kind === "item" ? idNow(about.key) : undefined;
    const subject =
      about.kind === "item" && key !== undefined && key !== about.key
        ? { ...about, key }
        : about;
    const marks = marksNow(one, idNow);
    return subject === one.subject && marks === one.marks
      ? one
      : { ...one, subject, marks };
  };

  const next = withConditions(
    {
      ...file,
      tasks: mapped(file.tasks, task),
      gates: mapped(file.gates, (gate) => {
        const conditions = mapped(gate.conditions, term);
        return conditions === gate.conditions ? gate : { ...gate, conditions };
      }),
      escalations: mapped(file.escalations, (one) => {
        const suppress = one.suppress && mute(one.suppress);
        const pull = one.shownHeads && idNow(one.shownHeads.pull);
        return suppress === one.suppress && pull === one.shownHeads?.pull
          ? one
          : {
              ...one,
              ...(suppress === undefined ? {} : { suppress }),
              ...(one.shownHeads === undefined || pull === undefined
                ? {}
                : { shownHeads: { ...one.shownHeads, pull } }),
            };
      }),
      issueDependencies: mapped(file.issueDependencies, (pair) => {
        const blocked = idNow(pair.blocked);
        const blocker = idNow(pair.blocker);
        return blocked === pair.blocked && blocker === pair.blocker
          ? pair
          : { ...pair, blocked, blocker };
      }),
    },
    condition,
  );
  const same = (
    [
      "tasks",
      "gates",
      "escalations",
      "troubles",
      "issueDependencies",
      "rows",
    ] as const
  ).every((part) => next[part] === file[part]);
  return same ? { file, said } : { file: next, said };
}
