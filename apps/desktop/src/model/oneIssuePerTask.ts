/**
 * The one-time migration to one controlling Issue per task
 * (`docs/orchestrator.md`, "One controlling Issue", and the migration's
 * `Task.links` row). A tasks file from before it kept a task's links as a
 * list of URLs (`links`: Issues, pull requests, anything), with labels
 * (`linkLabels`) and hand-made relations (`relations`, `--under` /
 * `--not-under`). On load, once:
 *
 * - **Non-GitHub links and labels** are dropped (a task links nothing but
 *   its Issue and that Issue's pull requests), and said.
 * - **A task linking several Issues** is split into one task per Issue,
 *   as before (`withOneIssuePerTask`): T keeps the first Issue I1 and
 *   everything that is not another Issue's — its agents, escalations, pin,
 *   request, scope, the pull requests at the top or under I1. Each further
 *   Ik becomes a task of its own, Nk: titled 「<T's title> (<owner/repo#n>)」,
 *   with Ik and the pull requests put under Ik by hand; no agent,
 *   escalation, scope or start of T's. Its place in the plan is T's (it
 *   comes after what T comes after and before what comes after T; T's
 *   deadline copied), its priority just below T's (N2 right under T, N3
 *   under N2, …), above the next task down; with no number left between
 *   them, below every open task.
 * - **Pull requests** wait for GitHub (`TasksFile.linkChecks`): a task
 *   with an Issue keeps them until DevHub has read which GitHub relates to
 *   that Issue (the others are dropped then); a task with no Issue holds
 *   none meanwhile, and gets the pull requests' single closing Issue as its
 *   Issue, else they are dropped (`linkCheckOutcome`, carried out by the
 *   service once it has read them).
 *
 * Every change is a line for the main leader (a `links_changed` row of
 * the ledger), told once. What is right afterwards (titles, which task the agents
 * belong to, whether one now waits on the other) is the leader's to fix.
 *
 * Idempotent: a file converted has no `links`. Pure.
 */

import { cardKey, cardRef, isPullKey } from "./cardTree.js";
import { TITLE_LIMIT, isRecord } from "./escalations.js";
import { taskRef, type PlanEdge } from "./plan.js";
import { withOneOffs } from "./standing.js";
import { PriorityError, defaultPriority, resolvePriority } from "./priority.js";
import {
  checkIssueUrl,
  checkPullUrl,
  type LinkCheck,
  type Task,
  type TasksFile,
} from "./tasks.js";

/** A stored task's links from before, as read from the file. */
interface LegacyLinks {
  readonly links: readonly string[];
  readonly labels: number;
  /** `--under`: pull request key → Issue key. */
  readonly under: ReadonlyMap<string, string>;
}

/** The tasks of `parsed` (the file as read) that kept links the old way, by id. */
function legacyOf(parsed: unknown): Map<number, LegacyLinks> {
  const out = new Map<number, LegacyLinks>();
  const tasks = isRecord(parsed) ? parsed["tasks"] : undefined;
  if (!Array.isArray(tasks)) return out;
  for (const one of tasks) {
    if (!isRecord(one) || typeof one["id"] !== "number") continue;
    if (
      one["links"] === undefined &&
      one["linkLabels"] === undefined &&
      one["relations"] === undefined
    )
      continue;
    const links = Array.isArray(one["links"])
      ? one["links"].filter((each): each is string => typeof each === "string")
      : [];
    const labels = isRecord(one["linkLabels"])
      ? Object.keys(one["linkLabels"]).length
      : 0;
    const under = new Map<string, string>();
    const relations = one["relations"];
    if (isRecord(relations) && Array.isArray(relations["under"]))
      for (const each of relations["under"]) {
        if (!isRecord(each)) continue;
        const pr = typeof each["pr"] === "string" ? cardKey(each["pr"]) : "";
        const issue =
          typeof each["issue"] === "string" ? cardKey(each["issue"]) : "";
        if (
          pr !== undefined &&
          issue !== undefined &&
          pr !== "" &&
          issue !== ""
        )
          under.set(pr, issue);
      }
    out.set(one["id"], { links, labels, under });
  }
  return out;
}

/** What the migration did, for the store and the main leader. */
export interface LinkMigration {
  readonly file: TasksFile;
  /** A line per change, for the main leader (`links_changed`). */
  readonly notices: readonly string[];
  /** A sentence for the log; undefined: nothing was converted. */
  readonly said?: string;
}

/**
 * The file (`file`, as `tasksFromJson` read `parsed`) with every task that
 * kept links the old way converted: split into one task per Issue, other
 * links dropped, its pull requests waiting for GitHub (`linkChecks`).
 */
export function withOneIssuePerTask(
  parsed: unknown,
  file: TasksFile,
  now: number,
): LinkMigration {
  const legacy = legacyOf(parsed);
  if (legacy.size === 0) return { file, notices: [] };
  const notices: string[] = [];
  const checks: LinkCheck[] = [...(file.linkChecks ?? [])];
  let tasks = [...file.tasks];
  let edges = [...file.edges];
  let next = file.nextTask;
  const splitTasks: string[] = [];
  /** Give `task` its Issue and pull requests; the pull requests wait for GitHub. */
  const settle = (task: Task, issue: string | undefined, prs: string[]) => {
    const open = task.done === undefined;
    if (open && prs.length > 0) checks.push({ task: task.id, pulls: prs });
    return {
      ...task,
      ...(issue === undefined ? {} : { issue: checkIssueUrl(issue) }),
      pulls: open && issue !== undefined ? prs : [],
    };
  };
  for (const original of file.tasks) {
    const old = legacy.get(original.id);
    if (old === undefined) continue;
    const ref = `%${String(original.id)}「${original.title}」`;
    const issues: string[] = [];
    const prs: string[] = [];
    const other: string[] = [];
    const urls = new Map<string, string>();
    for (const link of old.links) {
      const key = cardKey(link);
      if (key === undefined) {
        other.push(link);
        continue;
      }
      if (!urls.has(key))
        urls.set(
          key,
          isPullKey(key) ? checkPullUrl(link) : checkIssueUrl(link),
        );
      const list = isPullKey(key) ? prs : issues;
      if (!list.includes(key)) list.push(key);
    }
    if (other.length > 0)
      notices.push(
        `- ${ref}: GitHub の Issue・PR でないリンクを外した: ${other.join(" ")}`,
      );
    if (old.labels > 0)
      notices.push(
        `- ${ref}: リンクのラベルを外した (${String(old.labels)} 件)`,
      );
    const url = (key: string) => urls.get(key)!;
    // The first Issue stays; each further one is a task of its own.
    const keptPrs = prs.filter((pr) => {
      const under = old.under.get(pr);
      return (
        under === undefined || under === issues[0] || !issues.includes(under)
      );
    });
    let kept = settle(
      { ...original, pulls: [] },
      issues[0] === undefined ? undefined : url(issues[0]),
      keptPrs.map(url),
    );
    if (issues.length === 0 && kept.done === undefined && prs.length > 0)
      notices.push(
        `- ${ref}: Issue がなく PR だけ (${prs.map(cardRef).join(", ")}): GitHub を読んで、PR が閉じる Issue が 1 つならそれをこのタスクの Issue にし、なければ PR を外す (結果は改めて伝える)`,
      );
    const made: { task: number; issue: string }[] = [];
    let anchor = original.id;
    if (original.done === undefined)
      for (const issue of issues.slice(1)) {
        const id = next++;
        const title = [...`${original.title} (${cardRef(issue)})`]
          .slice(0, TITLE_LIMIT)
          .join("");
        let priority: number;
        try {
          priority = resolvePriority(tasks, undefined, { after: anchor });
        } catch (error: unknown) {
          if (!(error instanceof PriorityError)) throw error;
          priority = defaultPriority(tasks);
        }
        const task = settle(
          {
            id,
            title,
            rev: 1,
            premiseRev: 1,
            ...(original.estimate === undefined
              ? {}
              : { estimate: original.estimate }),
            ...(original.deadline === undefined
              ? {}
              : { deadline: original.deadline }),
            pulls: [],
            agents: [],
            createdAt: now,
            updatedAt: now,
            priority,
          },
          url(issue),
          prs.filter((pr) => old.under.get(pr) === issue).map(url),
        );
        tasks = [...tasks, task];
        anchor = id;
        const self = taskRef(original.id);
        const copied: PlanEdge[] = file.edges.flatMap((edge) =>
          edge.to === self
            ? [{ from: edge.from, to: taskRef(id) }]
            : edge.from === self
              ? [{ from: taskRef(id), to: edge.to }]
              : [],
        );
        edges = [...edges, ...copied];
        made.push({ task: id, issue });
      }
    if (made.length > 0) {
      kept = { ...kept, rev: kept.rev + 1, premiseRev: kept.premiseRev + 1 };
      notices.push(
        `- ${ref}: ${cardRef(issues[0]!)} のまま。${made.map((one) => `%${String(one.task)} に ${cardRef(one.issue)}`).join("、")} (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下)`,
      );
      splitTasks.push(
        `%${String(original.id)} split into ${[original.id, ...made.map((one) => one.task)].map((id) => `%${String(id)}`).join(", ")}`,
      );
    }
    tasks = tasks.map((one) =>
      one.id === original.id ? { ...kept, updatedAt: now } : one,
    );
  }
  return {
    file: {
      ...file,
      tasks,
      edges,
      nextTask: next,
      ...(notices.length === 0
        ? {}
        : {
            standings: withOneOffs(
              file.standings ?? [],
              "links_changed",
              notices,
              now,
            ),
          }),
      ...(checks.length === 0 ? {} : { linkChecks: checks }),
    },
    notices,
    said: `a task has one controlling Issue and its pull requests now: ${String(legacy.size)} task(s) converted${splitTasks.length === 0 ? "" : ` (${splitTasks.join("; ")})`}; their pull requests are checked against GitHub once it is read (the main leader is told).`,
  };
}

/** What GitHub says of one card, for a link check (`linkCheckOutcome`). */
export interface CheckedCard {
  /** The items GitHub relates it to, by key; undefined: not known in full. */
  readonly related: readonly string[] | undefined;
}

/** What a link check comes to, once GitHub has been read. */
export type LinkCheckOutcome =
  /** Not decided yet: a card not read, or its relations not known in full. */
  | { readonly kind: "wait" }
  /** The task's pull requests: `kept` stay (by key), the rest are dropped. */
  | {
      readonly kind: "pulls";
      readonly kept: readonly string[];
      readonly dropped: readonly string[];
    }
  /** A task with no Issue: it gets `issue` (by key), and `kept` under it. */
  | {
      readonly kind: "issue";
      readonly issue: string;
      readonly kept: readonly string[];
      readonly dropped: readonly string[];
    }
  /** A task with no Issue, and no single Issue its pull requests close: all dropped. */
  | {
      readonly kind: "none";
      readonly dropped: readonly string[];
      readonly issues: readonly string[];
    };

/**
 * A link check's outcome (`TasksFile.linkChecks`), from what GitHub says
 * of the task's Issue (`issue`, by key; undefined: none) and the checked
 * pull requests (`read`, by key; undefined: not read). A pull request
 * stays when either side relates it to the Issue. `taken`: an Issue that
 * another open task has already, never given to this one.
 */
export function linkCheckOutcome(
  check: LinkCheck,
  issue: string | undefined,
  read: (key: string) => CheckedCard | undefined,
  taken: (issue: string) => boolean,
): LinkCheckOutcome {
  const prs = check.pulls.flatMap((one) => cardKey(one) ?? []);
  const facts = prs.map(read);
  if (facts.some((one) => one?.related === undefined)) return { kind: "wait" };
  const closes = (at: number) =>
    facts[at]!.related!.filter((key) => !isPullKey(key));
  if (issue === undefined) {
    const issues = [...new Set(prs.flatMap((_, at) => closes(at)))];
    if (issues.length !== 1 || taken(issues[0]!))
      return { kind: "none", dropped: prs, issues };
    const only = issues[0]!;
    const kept = prs.filter((_, at) => closes(at).includes(only));
    return {
      kind: "issue",
      issue: only,
      kept,
      dropped: prs.filter((pr) => !kept.includes(pr)),
    };
  }
  const own = read(issue);
  if (own?.related === undefined) return { kind: "wait" };
  const kept = prs.filter(
    (pr, at) => own.related!.includes(pr) || closes(at).includes(issue),
  );
  return {
    kind: "pulls",
    kept,
    dropped: prs.filter((pr) => !kept.includes(pr)),
  };
}

/** The main leader's line for a link check carried out (`links_changed`). */
export function linkCheckLine(
  task: Pick<Task, "id" | "title">,
  outcome: Exclude<LinkCheckOutcome, { kind: "wait" }>,
): string | undefined {
  const ref = `%${String(task.id)}「${task.title}」`;
  const dropped =
    outcome.dropped.length === 0
      ? ""
      : `${outcome.dropped.map(cardRef).join(", ")} を外した (この Issue と GitHub 上の関係がない)`;
  switch (outcome.kind) {
    case "pulls":
      return dropped === "" ? undefined : `- ${ref}: ${dropped}`;
    case "issue":
      return `- ${ref}: PR が閉じる Issue ${cardRef(outcome.issue)} をこのタスクの Issue にした${outcome.kept.length === 0 ? "" : ` (PR ${outcome.kept.map(cardRef).join(", ")})`}${dropped === "" ? "" : `。${dropped}`}`;
    case "none":
      return `- ${ref}: PR ${outcome.dropped.map(cardRef).join(", ")} を外した: ${outcome.issues.length === 0 ? "閉じる Issue がない" : `閉じる Issue が 1 つに決まらない、または別のタスクのもの (${outcome.issues.map(cardRef).join(", ")})`}。このタスクは Issue なし`;
  }
}
