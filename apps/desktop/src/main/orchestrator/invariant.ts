/**
 * What DevHub reads off GitHub's items, the agents and the plan for the
 * orchestrator (`docs/orchestrator.md`, "News for the member" and "What goes to the
 * leader, and how"): never a task's state — that is the loop's
 * (`model/taskState.ts`, `OrchestratorService.#pass`).
 *
 * - **A task's observations** (`InvariantReading.observations`): what its
 *   member must hear about its own pull requests — a failing check on a
 *   head, unresolved review threads, a pull request open under a closed
 *   Issue. The loop records each as a row of the ledger about the task, to
 *   its member (none while the mode keeps it waiting), and delivers it.
 * - **A task's rule-kind conditions** (`InvariantReading.leader`): what
 *   only the leader can settle — a workflow's wait with no gate
 *   (`wait_unrecorded`), an Issue in no workflow state
 *   (`workflow_unmatched`). (A gate past its expected time is the gate's,
 *   not its tasks': `OrchestratorService.#sayGatesOverdue`.) The loop raises
 *   each as a notice to the leader on the task (`OrchestratorService.#noticeConditions`),
 *   counted again only when its marks move.
 * - **A managed agent** bound to no open task: `agent.untasked`.
 * - **The plan's** subjects (`PlanNeed`): the external gates due a check.
 *
 * An item of the population no task's cards cover is not said: DevHub makes
 * it a task itself (`OrchestratorService.#adoptItems`).
 */

import { linkNamesItem } from "../../model/github.js";
import {
	cardKey,
	type CardClass,
	type CardsState,
} from "../../model/cardTree.js";
import { injected } from "../../model/injectedTexts.js";
import type { Condition, StandingKind, NotRead } from "../../model/standing.js";
import { subjectKey, taskSubject } from "../../model/subject.js";
import {
	breachWords,
	stateTypeOf,
	needsActionWords,
	shortId,
	subjectOf,
	type Breach,
	type StateEvent,
	type EventAgent,
	type EventItem,
	type PlanSubject,
} from "./events.js";

/** A node of the plan that needs the orchestrator, as the service reads it. */
export interface PlanNeed {
	/** Its own line: `t3~t5 scope_conflict`. */
	readonly key: string;
	readonly node: string;
	readonly title?: string;
	readonly breach: Breach;
	/** Lines under it, each whole (`gate.check`: one per gate due). */
	readonly lines?: readonly string[];
	/** The rows of the ledger it says (a `gate_check` per gate due). */
	readonly conditions: readonly Condition[];
	/** Since when it has needed action. */
	readonly since: number;
}

/**
 * The meta key `issue assign` (and Assign Issue) writes with the item an
 * agent was started on, by URL: what the Sidebar and the person read. The
 * invariant reads it only to leave the person's own work out.
 */
export const ISSUE_LINK_KEY = "issue";

/**
 * Why an agent may not be started on `item`: one is on it already. The one
 * rule every start reads — the window's Assign Issue, `issue assign`,
 * `agent new --task` and a start held for a slot being carried out — so they
 * refuse in the same words, in their validation step, before anything is made.
 * `undefined`: nobody is on it.
 */
export function startRefusal(
	agents: readonly {
		readonly name: string;
		readonly meta?: Readonly<Record<string, string>>;
	}[],
	item: {
		readonly owner: string;
		readonly repository: string;
		readonly number: number;
	},
): string | undefined {
	const running = agents.find((agent) =>
		linkNamesItem(agent.meta?.[ISSUE_LINK_KEY], item),
	);
	return running === undefined
		? undefined
		: `${item.owner}/${item.repository}#${String(item.number)} already has an agent (${running.name}). Go to it, or stop it first.`;
}

/** An item's conversation comments as read: how many, and the last one. */
export interface ItemComments {
	readonly count: number;
	readonly last?: {
		readonly url?: string;
		readonly author?: string;
		/**
		 * Written by DevHub's side (an agent, as the person): it starts with a
		 * bracketed marker line (`[devhub]`) — recognisable, so no event.
		 */
		readonly devhub: boolean;
		/**
		 * Its author is the viewer — the person's own login, whoever typed it
		 * (the person, or an agent with their token): no event. Who typed it
		 * cannot be told apart, so it is never carried as the master's words.
		 */
		readonly mine: boolean;
	};
}

/** A pull request's state, as `status` gives it. */
export interface PullFacts {
	readonly number: number;
	readonly url?: string;
	readonly state: "open" | "draft" | "closed" | "merged";
	/**
	 * GitHub's review decision; `none` when it has none. Absent: its details
	 * are not read yet — unread, never `none` (nor its threads 0, nor its
	 * checks `none`: those three are read together).
	 */
	readonly review?:
		| "approved"
		| "changes_requested"
		| "review_required"
		| "none";
	/** Its unresolved review threads; absent: not read yet. */
	readonly unresolved?: number;
	/**
	 * Its unresolved review threads whose last comment is not the viewer's
	 * (`review_comments`); absent: not read yet.
	 */
	readonly awaiting?: number;
	/** Its head commit's checks; `none` when nothing reported; absent: not read yet. */
	readonly checks?: "passing" | "failing" | "pending" | "none";
	/** Its head commit (`oid`), when read: a new failing head is a new onset. */
	readonly head?: string;
	readonly title?: string;
	/** Its diff in lines, when read. */
	readonly additions?: number;
	readonly deletions?: number;
	/** The branch it is to merge into, when read. */
	readonly base?: string;
	/** `owner/name` of its head's repository, when read (a fork's, or its own). */
	readonly headRepo?: string;
	readonly headBranch?: string;
	readonly authoredByMe?: boolean;
	readonly commentMarkers?: readonly string[];
}

/**
 * An item — an Issue or a pull request, one thing here — as last read: one
 * assigned to the viewer on a registered Project, or one a task links (then
 * possibly closed, unassigned, or on no registered Project).
 */
export interface ItemFacts {
	readonly item: EventItem;
	readonly kind: "issue" | "pr";
	readonly state: "open" | "closed" | "merged";
	/** Whether it is assigned to the person itself (assignment is per card). */
	readonly assignedToMe: boolean;
	/**
	 * The items GitHub relates it to, by key (`issueUrlKey`): closing
	 * references and Development connections still standing. A task's card
	 * tree is built from them (`model/cardTree.ts`).
	 */
	readonly related?: readonly string[];
	/**
	 * `related` is not known in full: GitHub did not answer one of its
	 * link fields, or cut it short (`ReadItem.linksUnknown`).
	 */
	readonly relatedUnknown?: true;
	/** Its lane (Status) on each registered Project it is on; empty: on none. */
	readonly projects: readonly {
		readonly project: string;
		readonly lane: string | null;
	}[];
	/**
	 * `projects` may not be all: GitHub did not give every Project it is on
	 * (`ReadItem.boardsPartial`). With `projects` empty, it is then not known
	 * to be on no registered Project.
	 */
	readonly projectsPartial?: true;
	/** Its assignees' logins, as read. */
	readonly assignees?: readonly string[];
	/** GitHub's `updatedAt`, as read: what a `changed:` gate compares. */
	readonly updatedAt?: string;
	/** An Issue closed: why, when GitHub says (`stateReason`). */
	readonly stateReason?: "completed" | "not_planned" | "duplicate";
	/**
	 * A pull request item's own review and CI state.
	 */
	readonly pull?: PullFacts;
	/** Its GitHub node id: what a write about it names. */
	readonly nodeId?: string;
	/** Its conversation comments, when read: how many, and the last. */
	readonly comments?: ItemComments;
	/**
	 * A pull request that no longer merges cleanly, as REST read it: true or
	 * false once read; absent while REST has not read it (unread, not false).
	 */
	readonly conflict?: boolean;
	/**
	 * The newest notification mentioning the viewer or asking its review
	 * (REST); null: the notifications were read and none does; absent: not
	 * read yet.
	 */
	readonly asked?: {
		readonly reason: "mention" | "review_requested";
		readonly at: string;
	} | null;
	/**
	 * An Issue's blockers (GitHub's "blocked by"), when GitHub gave them in
	 * full (`ReadItem.blockedBy`): what the dependency sync reads.
	 */
	readonly blockedBy?: readonly {
		readonly id: string;
		readonly url: string;
		readonly title?: string;
		readonly open: boolean;
	}[];
}

export interface InvariantAgent {
	readonly id: string;
	readonly name: string;
	/** Its Workspace as `ws=` names it, its id and its label. */
	readonly ws: string;
	readonly workspaceId: string;
	readonly workspaceLabel?: string;
	readonly managed: boolean;
	/** working, background, waiting, idle, error, unknown. */
	readonly status: string;
	readonly stopping: boolean;
	/** A message to it waits to be sent: at work, though idle. */
	readonly sending?: boolean;
	/** Its meta `issue=`: the item it was started on. */
	readonly issue?: string;
	/** Its Workspace's pull request, as the Sidebar has it. */
	readonly pull?: PullFacts;
	/**
	 * It is the contact of an open escalation (a rule-based one included):
	 * `agent.untasked` is exempt while it is.
	 */
	readonly escalated?: boolean;
}

/** An open task, as the invariant reads it. */
export interface InvariantTask {
	readonly id: number;
	readonly title: string;
	readonly workflow?: {
		readonly name: string;
		readonly instruction?: string | undefined;
	};
	/**
	 * Its Issue is in no workflow state, where it was read (`レーン …、アサイン …`):
	 * `workflow_unmatched`.
	 */
	readonly workflowUnmatched?: { readonly where: string };
	/**
	 * The observed events its workflow state mutes (`WorkflowState.mute`):
	 * not said while it is read in that state.
	 */
	readonly muted?: readonly StandingKind[];
	/** Its cards' URLs: its controlling Issue and its pull requests. */
	readonly cardUrls: readonly string[];
	/** Its bound agents, by id (open or not). */
	readonly agents: readonly string[];
	/** Its open escalations, by id. */
	readonly escalations: readonly number[];
	/**
	 * Gates before it whose satisfier is its own work (`Plan.selfHeld`),
	 * which hold nothing: said on its line, so nobody waits for them.
	 */
	readonly voidGates?: readonly number[];
	/**
	 * Its cards (`model/cardTree.ts`): the Issue and its pull requests by key, each card's class
	 * (undefined: not read), and its standing from them. Absent: none read
	 * (its links alone, as a plain task).
	 */
	readonly cards?: {
		readonly cardKeys: readonly string[];
		readonly classes: ReadonlyMap<string, CardClass | undefined>;
		readonly state: CardsState;
		/** Its open pull requests under a closed Issue (`owner/repo#N`): `pr_under_closed_issue`. */
		readonly orphans?: readonly {
			readonly pr: string;
			readonly issue: string;
		}[];
	};
	/** Its cards are blocked, no open gate is before it and no agent of it is at work (`wait_unrecorded`). */
	readonly blockedNoGate?: true;
}

export interface InvariantInput {
	/**
	 * Every item on the registered Projects as last read, and the ones tasks
	 * link; undefined while the population is not known (GitHub not read, or
	 * not in full yet). With no Project registered, the ones tasks link alone.
	 */
	readonly items: readonly ItemFacts[] | undefined;
	/** Every agent but the orchestrator. */
	readonly agents: readonly InvariantAgent[];
	/** The open tasks. */
	readonly tasks: readonly InvariantTask[];
	/** The plan's subjects (`PlanNeed`). */
	readonly plan?: readonly PlanNeed[];
}

/** The items, by URL key, as `parkedOnBoard` looks them up. */
export function itemsByKey(
	items: readonly ItemFacts[] | undefined,
): Map<string, ItemFacts> {
	const byKey = new Map<string, ItemFacts>();
	for (const one of items ?? [])
		if (one.item.url !== undefined) {
			const key = issueUrlKey(one.item.url);
			if (!byKey.has(key)) byKey.set(key, one);
		}
	return byKey;
}

/** One subject that breaks the invariant now. */
export interface NeedsActionSubject {
	/** `item <url key>`, `agent <id>` or `plan <key>`. */
	readonly key: string;
	readonly kind: "issue" | "pr" | "agent" | "plan";
	readonly plan?: PlanSubject;
	readonly item?: EventItem;
	readonly agent?: EventAgent;
	readonly ws?: string;
	/** The clause it fails: what its line says. */
	readonly breach: Breach;
	/** Lines under it, each whole (`gate.check`). */
	readonly lines?: readonly string[];
	/** The rows of the ledger it says (`StateEvent.conditions`). */
	readonly conditions: readonly Condition[];
	/** Since when it has needed action, when the reading knows (the plan's). */
	readonly since?: number;
	/** Its state, `key=value`: not said. */
	readonly facts: readonly string[];
}

/** How an agent stands, for its row, `agent show` and `status`. */
export interface AgentStanding {
	readonly settled: boolean;
	/** The clause it fails, when it is its own subject (`no_task`). */
	readonly breach?: Breach;
	/** The open task it is bound to. */
	readonly task?: number;
}

/**
 * The rule kinds read off a task (`InvariantReading.leader`), each raised
 * to the leader as a notice on the task (`OrchestratorService.#noticeConditions`).
 */
export type LeaderReason = "wait_unrecorded" | "workflow_unmatched";

/** What a task needs the leader for, read off it now. */
export interface LeaderCondition {
	/** Every rule kind that holds. */
	readonly reasons: readonly LeaderReason[];
	/** What made them hold, and its workflow state. */
	readonly onset: string;
	/** What each is about and what settles it. */
	readonly detail: string;
	/**
	 * One token per thing that holds (`wait_unrecorded`, `workflow <name>`):
	 * a rule kind the leader settled is raised again only when they move.
	 */
	readonly marks: Readonly<Record<string, number>>;
}

/** How an item stands, for `status`. */
export interface ItemStanding {
	readonly key: string;
	readonly facts: ItemFacts;
	readonly inPopulation: boolean;
	/** The open tasks whose cards it is. */
	readonly tasks: readonly number[];
}

/**
 * What a task's member must hear: a condition of the ledger's about the
 * task, of a kind said to the member (`ci_failing`, marks `<pr>@<head>`),
 * a count where more is new (unresolved threads), and its words.
 */
export interface Observation extends Condition {
	/**
	 * Recorded as already delivered: a baseline (a card's comments as first
	 * read) or what DevHub's side wrote itself — said to nobody.
	 */
	readonly quiet?: true;
}

/** A task's observations, and what of them could not be read now. */
export interface TaskObservations {
	readonly seen: readonly Observation[];
	readonly notRead: NotRead;
	/**
	 * A card of it, or a pull request's details (checks, threads), not read
	 * now: what shows the task moving (`no_progress`'s marks) is not known.
	 */
	readonly factsNotRead: boolean;
}

/**
 * What of a task's member rows could not be read: those of `kind` (any,
 * absent) about `card` (any, absent) — a row's marks name its card first
 * (`key`, `key@…`, `key …`).
 */
interface ReadGap {
	readonly kind?: StandingKind;
	readonly card?: string;
}

function gapsNotRead(gaps: readonly ReadGap[]): NotRead {
	if (gaps.length === 0) return () => false;
	return (row) =>
		gaps.some(
			(gap) =>
				(gap.kind === undefined || gap.kind === row.kind) &&
				(gap.card === undefined ||
					row.marks === gap.card ||
					row.marks.startsWith(`${gap.card}@`) ||
					row.marks.startsWith(`${gap.card} `)),
		);
}

export interface InvariantReading {
	readonly needsAction: readonly NeedsActionSubject[];
	readonly agents: ReadonlyMap<string, AgentStanding>;
	/** Every item read, by its URL key. */
	readonly items: ReadonlyMap<string, ItemStanding>;
	/** Each open task's rule-kind conditions, when it needs the leader. */
	readonly leader: ReadonlyMap<number, LeaderCondition>;
	/**
	 * Each open task's observations for its member (rows `to: member`), and
	 * what of them could not be read now (`NotRead`: a card not read, a pull
	 * request's details or REST's signals not read yet): its rows stand.
	 */
	readonly observations: ReadonlyMap<number, TaskObservations>;
	/** The population is known (GitHub's items read in full). */
	readonly known: boolean;
}

/** An item URL, compared without case, a trailing slash or a fragment. */
export function issueUrlKey(url: string): string {
	return (
		cardKey(url) ??
		url
			.trim()
			.replace(/[#?].*$/u, "")
			.replace(/\/+$/u, "")
			.toLowerCase()
	);
}

/**
 * An Issue's or pull request's link key: its URL without what follows its
 * number (`/files`, `#issuecomment-…`). Undefined for any other link.
 */
export const itemLinkKey = cardKey;

/** `repo#123`: the repository and the number. */
export function issueToken(item: EventItem): string {
	return `${item.repo === "" ? "" : item.repo}#${String(item.number)}`;
}

/** An item as a line names it: `issue=acme/app#1`, `pr=acme/app#9`. */
export function itemToken(kind: "issue" | "pr", item: EventItem): string {
	return `${kind}=${issueToken(item)}`;
}

// --- facts: a subject's state, kept to see it move --------------------------------

function pullFacts(pull: PullFacts | undefined): string[] {
	if (pull === undefined) return ["pr=none"];
	return [
		`pr=#${String(pull.number)}`,
		`pr_state=${pull.state}`,
		`review=${pull.review ?? "unread"}`,
		`unresolved=${pull.unresolved === undefined ? "unread" : String(pull.unresolved)}`,
		`checks=${pull.checks ?? "unread"}`,
	];
}

export function inPopulation(item: ItemFacts): boolean {
	return item.state === "open" && item.assignedToMe && item.projects.length > 0;
}

/** The invariant, read off one moment's state. */
export function readInvariant(input: InvariantInput): InvariantReading {
	const { items, agents, tasks } = input;
	const needsAction: NeedsActionSubject[] = [];
	const standings = new Map<string, AgentStanding>();
	const itemStandings = new Map<string, ItemStanding>();
	const leader = new Map<number, LeaderCondition>();
	const observations = new Map<number, TaskObservations>();
	const byKey = new Map<string, ItemFacts>();
	for (const one of items ?? [])
		if (one.item.url !== undefined) {
			const key = issueUrlKey(one.item.url);
			if (!byKey.has(key)) byKey.set(key, one);
		}
	const agentById = new Map(agents.map((one) => [one.id, one]));
	const taskOf = new Map<string, InvariantTask>();
	for (const task of tasks)
		for (const id of task.agents) if (!taskOf.has(id)) taskOf.set(id, task);
	// Its cards: as read, else its own.
	const cardKeys = (task: InvariantTask) =>
		task.cards?.cardKeys ??
		task.cardUrls.flatMap((link) => {
			const key = itemLinkKey(link);
			return key === undefined ? [] : [key];
		});
	const linkedItems = (task: InvariantTask) =>
		cardKeys(task).flatMap((key) => {
			const item = byKey.get(key);
			return item === undefined ? [] : [item];
		});
	// The tasks.
	for (const task of tasks) {
		const on = task.agents.flatMap((id) => {
			const agent = agentById.get(id);
			return agent === undefined ? [] : [agent];
		});
		const id = String(task.id);
		const reasons: LeaderReason[] = [];
		const onset: string[] = [];
		const where: string[] = [];
		const marks: Record<string, number> = {};
		const seen: Observation[] = [];
		const subject = taskSubject(task.id);
		const orphans = task.cards?.orphans ?? [];
		// Its own pull requests, explicitly linked to it: what they say is
		// its member's to hear.
		const pulls = new Map<string, { ref: string; pull: PullFacts }>();
		for (const item of linkedItems(task))
			if (item.kind === "pr" && item.pull !== undefined)
				pulls.set(issueUrlKey(item.item.url ?? issueToken(item.item)), {
					ref: issueToken(item.item),
					pull: item.pull,
				});
		const linked = new Set(cardKeys(task));
		for (const agent of on) {
			const pull = agent.pull;
			if (pull?.url === undefined) continue;
			const key = issueUrlKey(pull.url);
			if (linked.has(key) && !pulls.has(key))
				pulls.set(key, { ref: pull.url, pull });
		}
		const open = [...pulls]
			.map(([key, one]) => ({ key, ...one }))
			.filter((one) => one.pull.state === "open" || one.pull.state === "draft");
		// What could not be read now: its rows stand as they are. A card not
		// read (none before GitHub's first complete pass; the cap, the rate
		// limit, an error), a pull request's details not read yet, REST's
		// signals not read yet.
		const gaps: ReadGap[] = [];
		const unreadCards = cardKeys(task).filter((key) => !byKey.has(key));
		for (const card of unreadCards) gaps.push({ card });
		// Which pull requests stand under a closed Issue needs every card.
		if (unreadCards.length > 0) gaps.push({ kind: "pr_under_closed_issue" });
		// Whether every card is closed, too.
		if (unreadCards.length > 0) gaps.push({ kind: "cards_closed" });
		// A merged or closed pull request has been read, and found to say
		// none of these (they are read only of an open one, and its rules
		// read only open ones): no gap, so its rows go — never kept unread,
		// to be said again.
		for (const one of open) {
			if (one.pull.checks === undefined)
				gaps.push({ kind: "ci_failing", card: one.key });
			if (one.pull.awaiting === undefined)
				gaps.push({ kind: "review_comments", card: one.key });
			if (one.pull.review === undefined) {
				gaps.push({ kind: "review_approved", card: one.key });
				gaps.push({ kind: "changes_requested", card: one.key });
			}
		}
		const openKeys = new Set(open.map((one) => one.key));
		for (const item of linkedItems(task)) {
			const card = issueUrlKey(item.item.url ?? issueToken(item.item));
			if (item.comments === undefined) gaps.push({ kind: "comment", card });
			if (item.asked === undefined) gaps.push({ kind: "mention", card });
			// Read as merged or closed (the item, or its pull request's
			// details): its conflict is read no more, so no gap. Its details
			// not read yet: what the item says decides.
			if (
				item.kind === "pr" &&
				item.conflict === undefined &&
				item.state === "open" &&
				(openKeys.has(card) || !pulls.has(card))
			)
				gaps.push({ kind: "conflict", card });
		}
		// A head whose checks still run says nothing yet: the outcome decides.
		for (const one of open.filter((pr) => pr.pull.checks === "failing")) {
			const ref = one.pull.url ?? one.ref;
			const head = one.pull.head;
			seen.push({
				subject,
				kind: "ci_failing",
				marks: `${one.key}@${head ?? "?"}`,
				text: injected("event_ci_failing", {
					PR: head === undefined ? ref : `${ref} (head ${head.slice(0, 7)})`,
					URL: one.pull.url ?? one.key,
				}),
			});
		}
		// Unresolved threads whose last comment is not ours: a thread we
		// answered last waits on the reviewer, not on the member.
		for (const one of open.filter((pr) => (pr.pull.awaiting ?? 0) > 0))
			seen.push({
				subject,
				kind: "review_comments",
				marks: one.key,
				count: one.pull.awaiting ?? 0,
				text: injected("event_review_comments", {
					PR: one.pull.url ?? one.ref,
					COUNT: String(one.pull.awaiting ?? 0),
				}),
			});
		for (const one of orphans)
			seen.push({
				subject,
				kind: "pr_under_closed_issue",
				marks: `${one.pr} ${one.issue}`,
				text: injected("pr_under_closed_issue", {
					ID: id,
					PAIRS: `PR ${one.pr} (Issue ${one.issue})`,
				}),
			});
		// Its cards' conversation comments: a new one is said, unless DevHub's
		// side or the viewer (the person, or an agent with their token: GitHub
		// tells them apart by nothing) wrote it — said, it would make the
		// member run and withdraw the escalation shown. The count is the mark;
		// none yet is a baseline.
		for (const item of linkedItems(task)) {
			const comments = item.comments;
			if (comments === undefined) continue;
			const last = comments.last;
			const where = item.item.url ?? issueToken(item.item);
			seen.push({
				subject,
				kind: "comment",
				marks: issueUrlKey(where),
				count: comments.count,
				text: injected("event_comment", {
					WHERE: last?.url ?? where,
					WHO: last?.author ?? "?",
				}),
				...(last === undefined || last.devhub || last.mine
					? { quiet: true as const }
					: {}),
			});
		}
		// A pull request that no longer merges cleanly: once per conflict
		// seen anew (the mark goes when it clears).
		for (const one of open)
			if (byKey.get(one.key)?.conflict === true)
				seen.push({
					subject,
					kind: "conflict",
					marks: one.key,
					text: injected("event_conflict", { PR: one.pull.url ?? one.ref }),
				});
		// The viewer mentioned, or asked for a review, on a card: once per
		// notification.
		for (const item of linkedItems(task)) {
			if (item.asked === undefined || item.asked === null) continue;
			const where = item.item.url ?? issueToken(item.item);
			seen.push({
				subject,
				kind: "mention",
				marks: `${issueUrlKey(where)}@${item.asked.at}`,
				text: injected("event_mention", {
					WHERE: where,
					WHAT:
						item.asked.reason === "review_requested"
							? "レビューを頼まれました"
							: "メンションされました",
				}),
			});
		}
		// A review's verdict on an open pull request: approved, or changes
		// requested — once each time GitHub's decision turns to it.
		for (const one of open) {
			const review = one.pull.review;
			if (review !== "approved" && review !== "changes_requested") continue;
			seen.push({
				subject,
				kind: review === "approved" ? "review_approved" : "changes_requested",
				marks: one.key,
				text: injected(
					review === "approved"
						? "event_review_approved"
						: "event_changes_requested",
					{ PR: one.pull.url ?? one.ref },
				),
			});
		}
		// Its pull requests merged or closed without merging: each once, with
		// what the member does next.
		for (const [key, one] of pulls) {
			const state = one.pull.state;
			if (state !== "closed" && state !== "merged") continue;
			seen.push({
				subject,
				kind: "pr_closed",
				marks: `${key} ${state}`,
				text: injected(
					state === "merged" ? "event_pr_merged" : "event_pr_closed",
					{ PR: one.pull.url ?? one.ref },
				),
			});
		}
		// Each of its Issues closed: once, with what the member does next — by
		// why it was closed, as GitHub says.
		for (const item of linkedItems(task)) {
			if (item.kind !== "issue" || item.state === "open") continue;
			const url = item.item.url ?? issueToken(item.item);
			const dropped =
				item.stateReason === "not_planned" || item.stateReason === "duplicate";
			seen.push({
				subject,
				kind: "issue_closed",
				marks: issueUrlKey(url),
				text: injected(
					dropped ? "event_issue_dropped" : "event_issue_closed",
					dropped
						? {
								ISSUE: url,
								WHY: item.stateReason === "duplicate" ? "重複" : "対応しない",
							}
						: { ISSUE: url },
				),
			});
		}
		// Every card closed or merged, each one read, and the task still open
		// (statiolake/project-items#249): the one close no other event says
		// — an Issue closed with nothing open under it, the last pull request
		// merged into a closed Issue. Once per such set of cards; a task its
		// workflow closes there (`done = "auto"`) is ended before it is told.
		const allCards = cardKeys(task);
		if (
			allCards.length > 0 &&
			unreadCards.length === 0 &&
			linkedItems(task).every((item) => item.state !== "open")
		)
			seen.push({
				subject,
				kind: "cards_closed",
				marks: linkedItems(task)
					.map(
						(item) =>
							`${issueUrlKey(item.item.url ?? issueToken(item.item))} ${item.state}`,
					)
					.sort()
					.join(","),
				text: injected("event_cards_closed", {
					CARDS: linkedItems(task)
						.map(
							(item) =>
								`${item.kind === "issue" ? "Issue" : "PR"} ${item.item.url ?? issueToken(item.item)} (${item.state === "merged" ? "マージ済み" : "クローズ済み"})`,
						)
						.join("、"),
				}),
			});
		const notRead = gapsNotRead(gaps);
		// What its workflow state mutes is not seen: the one place a state
		// decides which of its events are said (nothing is read here of
		// whose card it is).
		const muted = new Set(task.muted ?? []);
		observations.set(task.id, {
			seen: seen.filter((one) => !muted.has(one.kind)),
			notRead,
			factsNotRead: gaps.some(
				(gap) =>
					gap.kind === undefined ||
					gap.kind === "ci_failing" ||
					gap.kind === "review_comments",
			),
		});
		if (task.blockedNoGate === true) {
			reasons.push("wait_unrecorded");
			marks["wait_unrecorded"] = 1;
			onset.push(
				`工程「${task.workflow?.name ?? "?"}」で待ちですが、待つものが記録されていません`,
			);
		}
		if (task.workflowUnmatched !== undefined) {
			reasons.push("workflow_unmatched");
			marks["workflow_unmatched"] = 1;
			onset.push("Issue がどの工程にも当てはまりません");
			where.push(task.workflowUnmatched.where);
		}
		if (reasons.length === 0) continue;
		if (task.workflow !== undefined)
			marks[`workflow ${task.workflow.name}`] = 1;
		leader.set(task.id, {
			reasons,
			onset: onset.join("。"),
			detail: where.length === 0 ? "" : `(${where.join("。")})`,
			marks,
		});
	}
	// The items, each with the open tasks whose cards it is (for `status`).
	const owners = new Map<string, number[]>();
	for (const task of tasks)
		for (const key of cardKeys(task))
			owners.set(key, [...(owners.get(key) ?? []), task.id]);
	for (const [key, item] of byKey)
		itemStandings.set(key, {
			key,
			facts: item,
			inPopulation: inPopulation(item),
			tasks: [...new Set(owners.get(key) ?? [])],
		});
	// The agents.
	for (const agent of agents) {
		const task = taskOf.get(agent.id);
		// Its own escalation stands for it: the person has it.
		if (!agent.managed || task !== undefined || agent.escalated === true) {
			standings.set(agent.id, {
				settled: true,
				...(task === undefined ? {} : { task: task.id }),
			});
			continue;
		}
		const breach: Breach = {
			clause: "untasked",
			detail: `${shortId(agent.id)} はどのタスクにも紐づいていません。`,
		};
		standings.set(agent.id, { settled: false, breach });
		needsAction.push({
			key: `agent ${agent.id}`,
			kind: "agent",
			agent: { id: agent.id, name: agent.name },
			ws: agent.ws,
			breach,
			conditions: [
				{
					subject: subjectKey({ kind: "agent", id: agent.id }),
					kind: "agent_untasked",
					marks: "untasked",
					text: breach.detail ?? breach.clause,
				},
			],
			facts: [
				`status=${agent.stopping ? "stopping" : agent.status}`,
				...pullFacts(agent.pull),
			],
		});
	}
	// The plan's.
	for (const need of input.plan ?? [])
		needsAction.push({
			key: `plan ${need.key}`,
			kind: "plan",
			plan: {
				kind: "plan",
				node: need.node,
				...(need.title === undefined ? {} : { title: need.title }),
				key: need.key,
			},
			breach: need.breach,
			...(need.lines === undefined ? {} : { lines: need.lines }),
			conditions: need.conditions,
			since: need.since,
			facts: [],
		});
	return {
		needsAction,
		agents: standings,
		items: itemStandings,
		leader,
		observations,
		known: items !== undefined,
	};
}

/**
 * The item a `status` reference names, in a reading: its URL, or
 * `owner/repo#N` (an Issue's or a pull request's number alike).
 */
export function findItem(
	reading: InvariantReading,
	ref: string,
): ItemStanding | undefined {
	const short = /^([\w.-]+\/[\w.-]+)#(\d+)$/u.exec(ref.trim());
	if (short === null) return reading.items.get(issueUrlKey(ref));
	const repo = short[1]!.toLowerCase();
	const number = Number(short[2]);
	return [...reading.items.values()].find(
		(one) =>
			one.facts.item.repo.toLowerCase() === repo &&
			one.facts.item.number === number,
	);
}

// --- the watch ---------------------------------------------------------------

/** A subject that needs action now, as the board and `status` show it. */
export interface NeedsActionView {
	readonly key: string;
	/** The dispatcher's subject for it (`subjectOf`). */
	readonly subject: string;
	readonly kind: "issue" | "pr" | "agent" | "plan";
	/** Its words, as its change line has them, without the `[type]`. */
	readonly line: string;
	/** The clause it fails: `unowned`, `stalled`, `behind`. */
	readonly clause: string;
	/** Since when it has needed action, as DevHub saw it. */
	readonly since: number;
}

export interface InvariantWatchPorts {
	readonly now: () => number;
	/**
	 * Since when `subject` has needed action, when the reading does not say
	 * (an agent's: its row of the ledger); undefined: from now.
	 */
	readonly since?: (subject: NeedsActionSubject) => number | undefined;
}

/** The event a subject is said as. */
export function eventOf(subject: NeedsActionSubject): StateEvent {
	const on: StateEvent["subject"] =
		subject.kind === "agent"
			? { kind: "agent", agent: subject.agent! }
			: subject.kind === "plan"
				? subject.plan!
				: { kind: subject.kind, item: subject.item! };
	return {
		type: stateTypeOf(on, subject.breach),
		subject: on,
		...(subject.ws === undefined ? {} : { ws: subject.ws }),
		breach: subject.breach,
		...(subject.lines === undefined ? {} : { lines: subject.lines }),
		conditions: subject.conditions,
	};
}

/**
 * The invariant's last reading, for the board and `status`. What is said
 * of it, and when, is the ledger's (`OrchestratorService.#sayStates`).
 */
export class InvariantWatch {
	#reading: InvariantReading = {
		needsAction: [],
		agents: new Map(),
		items: new Map(),
		leader: new Map(),
		observations: new Map(),
		known: false,
	};

	constructor(private readonly ports: InvariantWatchPorts) {}

	get reading(): InvariantReading {
		return this.#reading;
	}

	observe(reading: InvariantReading): void {
		this.#reading = reading;
	}

	/** How an agent stands, as of the last reading. */
	standing(agentId: string): AgentStanding | undefined {
		return this.#reading.agents.get(agentId);
	}

	/** One subject's view, if it needs action now. */
	view(key: string): NeedsActionView | undefined {
		const subject = this.#reading.needsAction.find((one) => one.key === key);
		return subject === undefined ? undefined : this.#view(subject);
	}

	#view(subject: NeedsActionSubject): NeedsActionView {
		const event = eventOf(subject);
		return {
			key: subject.key,
			subject: subjectOf(event),
			kind: subject.kind,
			line: needsActionWords(event),
			clause: breachWords(subject.breach),
			since: subject.since ?? this.ports.since?.(subject) ?? this.ports.now(),
		};
	}

	/** Every subject that needs action now. */
	needsAction(): readonly NeedsActionView[] {
		return this.#reading.needsAction.map((subject) => this.#view(subject));
	}
}
