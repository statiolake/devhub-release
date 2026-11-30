/**
 * A task's cards: the Issues and pull requests it is about, as a tree
 * (`docs/orchestrator.md`, "The task's cards").
 *
 * - **The tree.** A task owns its Issue, with its pull requests under it
 *   (0 or more), and pull requests under no Issue at the top. A task links
 *   one Issue at most (`checkOneIssue`, `model/tasks.ts`); the tree still
 *   reads several, as GitHub's relations can reach another.
 * - **Relations.** An Issue→pull request relation is *detected* from
 *   GitHub (closing references and the Development box's connections, with
 *   its disconnects: `githubItems.ts`) or *manual*, stored on the task
 *   (`task link T <pr> --under <issue>`, `--not-under <issue>`). **Manual
 *   wins**: a pull request put under an Issue by hand is under that one
 *   only, and a detected relation taken off by hand (`notUnder`) is gone.
 * - **The lane set** is every Issue and pull request in the tree: the
 *   task's own links and everything reached from them through the
 *   relations, transitively (an Issue's pull requests, and the other
 *   Issues those close). The one set every rule reads — the task's state,
 *   the gate rule, the start-time lane move, nudges, assignment.
 * - **The roots** are the cards judged: each Issue and each top-level pull
 *   request. A pull request under an Issue is only linked to it: its lane,
 *   state and assignees take no part in the task's state, the start
 *   refusal or which items start a task. Per-PR checks on the work itself
 *   (`ci_failing`, `unresolved_comments`) still read it.
 * - **Card classes.** Each card is exactly one of: closed (closed or
 *   merged), blocked (open, in a `blocked_lanes` lane), parked (open, in a
 *   `quiet_lanes` lane), not mine (open, not assigned to the person) or
 *   workable (open, none of those).
 * - **The task's standing from its cards** (`cardsStateOf`): blocked when
 *   every card is blocked or closed and one is blocked; workable when one
 *   is workable; unknown when none is workable and one is not read from
 *   GitHub (waiting, never nudged: DevHub says why it is unread, as a
 *   DevHub problem); none with no card (a plain task); closed when every
 *   card is closed (not a hold: the work is done but the task is not, so it
 *   is driven toward its completion report); otherwise held (only parked,
 *   not-mine or closed cards, one parked or not mine): waiting, never
 *   nudged.
 * - **An open pull request under a closed Issue** (`openPrsUnderClosedIssues`)
 *   is an inconsistency the roots alone do not show: it is said
 *   (`pr_under_closed_issue`) and, while it stands, an all-closed task is
 *   not asked for its completion report.
 *
 * Pure.
 */

import { laneOf, type ProjectLane } from "./orchestratorSettings.js";

/** An Issue's or pull request's key: its URL, lower case, nothing after its number. */
export function cardKey(link: string): string | undefined {
  const item = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/(?:pull|issues)\/\d+/iu.exec(
    link.trim(),
  );
  return item === null ? undefined : item[0].toLowerCase();
}

/** Whether a card key is a pull request's. */
export function isPullKey(key: string): boolean {
  return /\/pull\/\d+$/u.test(key);
}

/** One manual relation: the pull request `pr` and the Issue `issue`, by key. */
export interface CardRelation {
  readonly pr: string;
  readonly issue: string;
}

/** The relations set by hand on a task: they win over the detected ones. */
export interface ManualRelations {
  /** `--under`: the pull request is under this Issue, and only it. */
  readonly under: readonly CardRelation[];
  /** `--not-under`: a detected relation taken off. */
  readonly notUnder: readonly CardRelation[];
}

export const NO_RELATIONS: ManualRelations = { under: [], notUnder: [] };

/** A task's cards as a tree, and the lane set they make. */
export interface CardTree {
  /** Its Issues, each with the pull requests under it, by key. */
  readonly issues: readonly {
    readonly key: string;
    readonly prs: readonly string[];
  }[];
  /** Pull requests under no Issue of the tree. */
  readonly prs: readonly string[];
  /** Every card of the tree, by key: the lane set. */
  readonly laneSet: readonly string[];
  /**
   * The cards that are judged: each Issue and each top-level pull request,
   * by key. A pull request under an Issue is only linked to it: it takes no
   * part in the task's state, the start refusal or ownership.
   */
  readonly roots: readonly string[];
}

/**
 * The tree of a task linking `links`, its manual relations `manual`, and
 * the detected relations `detected` (each item's directly related items,
 * by key, either side's word: read symmetrically).
 */
export function cardTreeOf(
  links: readonly string[],
  manual: ManualRelations | undefined,
  detected: ReadonlyMap<string, readonly string[]>,
): CardTree {
  const relations = manual ?? NO_RELATIONS;
  const edges = new Map<string, Set<string>>();
  const join = (a: string, b: string) => {
    (edges.get(a) ?? edges.set(a, new Set()).get(a)!).add(b);
    (edges.get(b) ?? edges.set(b, new Set()).get(b)!).add(a);
  };
  const pinned = new Map(relations.under.map((one) => [one.pr, one.issue]));
  const off = new Set(
    relations.notUnder.map((one) => `${one.pr} ${one.issue}`),
  );
  for (const [from, tos] of detected)
    for (const to of tos) {
      const fromPr = isPullKey(from);
      if (fromPr === isPullKey(to)) continue; // only Issue–pull request
      const pr = fromPr ? from : to;
      const issue = fromPr ? to : from;
      // Manual wins: a pull request put under an Issue by hand is under it only.
      if (pinned.has(pr) || off.has(`${pr} ${issue}`)) continue;
      join(pr, issue);
    }
  for (const [pr, issue] of pinned) join(pr, issue);
  const own = [
    ...new Set(
      links.flatMap((link) => {
        const key = cardKey(link);
        return key === undefined ? [] : [key];
      }),
    ),
  ];
  const seen = new Set(own);
  const order = [...own];
  for (let at = 0; at < order.length; at += 1)
    for (const next of edges.get(order[at]!) ?? [])
      if (!seen.has(next)) {
        seen.add(next);
        order.push(next);
      }
  const issues = order.filter((key) => !isPullKey(key));
  const placed = new Map<string, string>();
  for (const pr of order.filter(isPullKey)) {
    const by = pinned.get(pr);
    const under =
      by !== undefined && seen.has(by)
        ? by
        : issues.find((issue) => edges.get(pr)?.has(issue) === true);
    if (under !== undefined) placed.set(pr, under);
  }
  const prs = order.filter((key) => isPullKey(key) && !placed.has(key));
  return {
    issues: issues.map((key) => ({
      key,
      prs: order.filter((pr) => placed.get(pr) === key),
    })),
    prs,
    laneSet: order,
    roots: [...issues, ...prs],
  };
}

/** A card's facts as read, for its class. */
export interface CardFacts {
  readonly state: "open" | "closed" | "merged";
  /** Assigned to the person, itself (its assignees only, never its author). */
  readonly assignedToMe: boolean;
  readonly projects: readonly {
    readonly project: string;
    readonly lane: string | null;
    readonly laneId?: string;
  }[];
}

export type CardClass =
  | "closed"
  | "blocked"
  | "parked"
  | "not_mine"
  | "workable";

/** The lanes the classes read: `[orchestrator.github]` `blocked_lanes`, `quiet_lanes`. */
export interface CardLanes {
  readonly blocked: readonly ProjectLane[];
  readonly quiet: readonly ProjectLane[];
}

/** A card's class, exactly one; undefined: not read. */
export function cardClassOf(
  facts: CardFacts | undefined,
  lanes: CardLanes,
): CardClass | undefined {
  if (facts === undefined) return undefined;
  if (facts.state !== "open") return "closed";
  if (laneOf(facts.projects, lanes.blocked) !== undefined) return "blocked";
  if (laneOf(facts.projects, lanes.quiet) !== undefined) return "parked";
  if (!facts.assignedToMe) return "not_mine";
  return "workable";
}

/** Why a held task waits: its cards are only these (not blocked, none workable). */
export type HeldWhy = "parked" | "not_mine";

/** A task's standing from its cards (`cardsStateOf`). */
export type CardsState =
  | { readonly kind: "none" }
  | { readonly kind: "workable" }
  | { readonly kind: "blocked" }
  /** No workable card, and one not read from GitHub: not known, never nudged. */
  | { readonly kind: "unknown" }
  /** Every card closed: not a hold — driven toward its completion report. */
  | { readonly kind: "closed" }
  | { readonly kind: "held"; readonly why: readonly HeldWhy[] };

/**
 * A task's standing from its cards' classes. A card not read
 * (`undefined`) counts as workable: nothing is known to hold it, so the
 * task is driven as one with no lane rule.
 */
export function cardsStateOf(
  classes: readonly (CardClass | undefined)[],
): CardsState {
  if (classes.length === 0) return { kind: "none" };
  if (classes.some((one) => one === "workable")) return { kind: "workable" };
  // A card not read (DevHub's own limits: not yet, the cap, the rate limit)
  // is neither workable nor blocked: the task's standing is not known.
  if (classes.some((one) => one === undefined)) return { kind: "unknown" };
  if (classes.some((one) => one === "blocked")) {
    if (classes.every((one) => one === "blocked" || one === "closed"))
      return { kind: "blocked" };
  }
  if (classes.every((one) => one === "closed")) return { kind: "closed" };
  const why = (["parked", "not_mine"] as const).filter((one) =>
    classes.includes(one),
  );
  return { kind: "held", why };
}

/** An open pull request `pr` under the closed Issue `issue`, by key. */
export interface PrUnderClosedIssue {
  readonly pr: string;
  readonly issue: string;
}

/**
 * The tree's open pull requests (neither closed nor merged)
 * under a closed Issue, by each card's state as read (`stateOf`;
 * undefined: not read, never said).
 */
export function openPrsUnderClosedIssues(
  tree: Pick<CardTree, "issues">,
  stateOf: (key: string) => CardFacts["state"] | undefined,
): PrUnderClosedIssue[] {
  return tree.issues.flatMap((issue) =>
    stateOf(issue.key) === "open" || stateOf(issue.key) === undefined
      ? []
      : issue.prs
          .filter((pr) => stateOf(pr) === "open")
          .map((pr) => ({ pr, issue: issue.key })),
  );
}

/** `owner/repo#N`: a card key the short way. */
export function cardRef(key: string): string {
  const parts = /\/([^/]+)\/([^/]+)\/(?:pull|issues)\/(\d+)$/u.exec(key);
  return parts === null ? key : `${parts[1]!}/${parts[2]!}#${parts[3]!}`;
}

/** The words of a held task's reason, as the state says it. */
export const HELD_WORDS: Readonly<Record<HeldWhy, string>> = {
  parked: "寝かせ中",
  not_mine: "担当が他の人",
};

/** `寝かせ中・担当が他の人`: a held task's reasons, for its state. */
export function heldWords(why: readonly HeldWhy[]): string {
  return why.map((one) => HELD_WORDS[one]).join("・");
}

/** The words of each class, as a tree row says it. */
export const CARD_CLASS_WORDS: Readonly<Record<CardClass, string>> = {
  closed: "closed",
  blocked: "blocked",
  parked: "parked",
  not_mine: "not mine",
  workable: "workable",
};
