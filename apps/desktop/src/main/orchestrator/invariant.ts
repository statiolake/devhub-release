/**
 * What DevHub reads off GitHub's items, the agents and the plan for the
 * orchestrator (`docs/orchestrator.md`, "Events" and "What goes to the
 * leader, and how"): never a task's state — that is the loop's
 * (`model/taskState.ts`, `OrchestratorService.#pass`).
 *
 * - **A task's observations** (`InvariantReading.observations`): what its
 *   member must hear about its own pull requests — a failing check on a
 *   head, unresolved review threads, a pull request open under a closed
 *   Issue. The loop records each as one of the task's `events` (none while
 *   the mode suppresses it) and delivers it to the member.
 * - **A task's rule-kind conditions** (`InvariantReading.leader`): what
 *   only the leader can settle — a gate past its expected time
 *   (`gate_overdue`), a workflow's wait with no gate (`wait_unrecorded`),
 *   an Issue in no workflow state (`workflow_unmatched`). The loop raises
 *   each as its rule kind to the leader (`OrchestratorService.#raiseRuleKinds`),
 *   again only when its marks move.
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
import {
	breachWords,
	stateTypeOf,
	isState,
	needsActionWords,
	shortId,
	subjectOf,
	type Breach,
	type StateEvent,
	type EventAgent,
	type EventItem,
	type OrchestratorEvent,
	type PlanSubject,
} from "./events.js";

/** A node of the plan that needs the orchestrator, as the service reads it. */
export interface PlanNeed {
	/** Its own line: `t12 unplaced`, `t3~t5 scope_conflict`. */
	readonly key: string;
	readonly node: string;
	readonly title?: string;
	readonly breach: Breach;
	/** Lines under it, each whole (`gate.check`: one per gate due). */
	readonly lines?: readonly string[];
	/** How long it stands before it is said again (absent: never). */
	readonly resendMs?: number;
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
		/** Its first words. */
		readonly excerpt: string;
		/**
		 * Written by DevHub's side (an agent, as the person): it starts with a
		 * bracketed marker line (`[devhub]`) — recognisable, so no event.
		 */
		readonly devhub: boolean;
	};
}

/** A pull request's state, as `status` gives it. */
export interface PullFacts {
	readonly number: number;
	readonly url?: string;
	readonly state: "open" | "draft" | "closed" | "merged";
	/** GitHub's review decision; `none` when it has none. */
	readonly review:
		| "approved"
		| "changes_requested"
		| "review_required"
		| "none";
	readonly unresolved: number;
	/** Its head commit's checks; `none` when nothing reported. */
	readonly checks: "passing" | "failing" | "pending" | "none";
	/** Its head commit (`oid`), when read: a new failing head is a new onset. */
	readonly head?: string;
	readonly title?: string;
	/** Its diff in lines, when read. */
	readonly additions?: number;
	readonly deletions?: number;
	readonly base?: string;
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
	/** A pull request that no longer merges cleanly, as REST read it. */
	readonly conflict?: true;
	/** The newest notification mentioning the viewer or asking its review (REST). */
	readonly asked?: {
		readonly reason: "mention" | "review_requested";
		readonly at: string;
	};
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
	readonly workflowUnmatched?: true;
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
	 * Mechanical gates before it past their expected time (`gate_overdue`):
	 * each with its whole words (what it waits on, who satisfies it, what
	 * moves it).
	 */
	readonly overdueGates?: readonly {
		readonly id: number;
		readonly detail: string;
	}[];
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
	 * not in full yet). Empty with no Project registered.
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
	readonly resendMs?: number;
	/** Its state, `key=value`: not said, and not an edge (`edge`). */
	readonly facts: readonly string[];
}

/** How an agent stands, for its row, `agent status` and `status`. */
export interface AgentStanding {
	readonly settled: boolean;
	/** The clause it fails, when it is its own subject (`no_task`). */
	readonly breach?: Breach;
	/** The open task it is bound to. */
	readonly task?: number;
}

/**
 * The rule kinds read off a task (`InvariantReading.leader`), each raised
 * to the leader on its own (`OrchestratorService.#raiseRuleKinds`).
 */
export type LeaderReason =
	| "gate_overdue"
	| "wait_unrecorded"
	| "workflow_unmatched";

/** What a task needs the leader for, read off it now. */
export interface LeaderCondition {
	/** Every rule kind that holds. */
	readonly reasons: readonly LeaderReason[];
	/** What made them hold, and its workflow state. */
	readonly onset: string;
	/** What each is about and what settles it. */
	readonly detail: string;
	/**
	 * One token per thing that holds (`gate_overdue g5`, `workflow <name>`):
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
 * What a task's member must hear (`Task.events`): its condition's key
 * (`ci_failing <pr>@<head>`), a count where more is new (unresolved
 * threads), and its words.
 */
export interface Observation {
	readonly key: string;
	readonly count?: number;
	readonly text: string;
	/**
	 * Recorded as already delivered: a baseline (a card's comments as first
	 * read) or what DevHub's side wrote itself — said to nobody.
	 */
	readonly quiet?: true;
}

export interface InvariantReading {
	readonly needsAction: readonly NeedsActionSubject[];
	readonly agents: ReadonlyMap<string, AgentStanding>;
	/** Every item read, by its URL key. */
	readonly items: ReadonlyMap<string, ItemStanding>;
	/** Each open task's rule-kind conditions, when it needs the leader. */
	readonly leader: ReadonlyMap<number, LeaderCondition>;
	/** Each open task's observations for its member (`Task.events`). */
	readonly observations: ReadonlyMap<number, readonly Observation[]>;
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
		`review=${pull.review}`,
		`unresolved=${String(pull.unresolved)}`,
		`checks=${pull.checks}`,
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
	const observations = new Map<number, readonly Observation[]>();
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
		const resolve: string[] = [];
		const marks: Record<string, number> = {};
		const seen: Observation[] = [];
		const orphans = task.cards?.orphans ?? [];
		// Its own pull requests, explicitly linked to it: what they say is
		// its member's to hear.
		const pulls = new Map<string, { ref: string; pull: PullFacts }>();
		for (const item of linkedItems(task))
			if (
				item.kind === "pr" &&
				item.pull !== undefined &&
				(task.cards !== undefined || item.assignedToMe)
			)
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
		// A head whose checks still run says nothing yet: the outcome decides.
		for (const one of open.filter((pr) => pr.pull.checks === "failing")) {
			const ref = one.pull.url ?? one.ref;
			const head = one.pull.head;
			seen.push({
				key: `ci_failing ${one.key}@${head ?? "?"}`,
				text: injected("event_ci_failing", {
					PR: head === undefined ? ref : `${ref} (head ${head.slice(0, 7)})`,
				}),
			});
		}
		for (const one of open.filter((pr) => pr.pull.unresolved > 0))
			seen.push({
				key: `review_comments ${one.key}`,
				count: one.pull.unresolved,
				text: injected("event_review_comments", {
					PR: one.pull.url ?? one.ref,
					COUNT: String(one.pull.unresolved),
				}),
			});
		for (const one of orphans)
			seen.push({
				key: `pr_under_closed_issue ${one.pr} ${one.issue}`,
				text: injected("pr_under_closed_issue", {
					ID: id,
					PAIRS: `PR ${one.pr} (Issue ${one.issue})`,
				}),
			});
		// Its cards' conversation comments: a new one is said, unless DevHub's
		// side wrote it. The count is the mark; none yet is a baseline.
		for (const item of linkedItems(task)) {
			const comments = item.comments;
			if (comments === undefined) continue;
			const last = comments.last;
			const where = item.item.url ?? issueToken(item.item);
			seen.push({
				key: `comment ${issueUrlKey(where)}`,
				count: comments.count,
				text: injected("event_comment", {
					WHERE: last?.url ?? where,
					WHO: last?.author ?? "?",
					EXCERPT: last?.excerpt ?? "",
				}),
				...(last === undefined || last.devhub ? { quiet: true as const } : {}),
			});
		}
		// A pull request that no longer merges cleanly: once per conflict
		// seen anew (the mark goes when it clears).
		for (const one of open)
			if (byKey.get(one.key)?.conflict === true)
				seen.push({
					key: `conflict ${one.key}`,
					text: injected("event_conflict", { PR: one.pull.url ?? one.ref }),
				});
		// The viewer mentioned, or asked for a review, on a card: once per
		// notification.
		for (const item of linkedItems(task)) {
			if (item.asked === undefined) continue;
			const where = item.item.url ?? issueToken(item.item);
			seen.push({
				key: `mention ${issueUrlKey(where)}@${item.asked.at}`,
				text: injected("event_mention", {
					WHERE: where,
					WHAT:
						item.asked.reason === "review_requested"
							? "レビューを頼まれた"
							: "メンションされた",
				}),
			});
		}
		// Its pull requests closed without merging, or merged while the
		// Issue stays open.
		const issueOpen = linkedItems(task).some(
			(item) => item.kind === "issue" && item.state === "open",
		);
		for (const [key, one] of pulls) {
			const state = one.pull.state;
			if (state !== "closed" && !(state === "merged" && issueOpen)) continue;
			seen.push({
				key: `pr_closed ${key} ${state}`,
				text: injected("event_pr_closed", {
					PR: one.pull.url ?? one.ref,
					WHAT:
						state === "closed"
							? "マージされずに閉じられました"
							: "マージされましたが、Issue はまだ開いています",
				}),
			});
		}
		if (seen.length > 0) observations.set(task.id, seen);
		if (task.blockedNoGate === true) {
			reasons.push("wait_unrecorded");
			marks["wait_unrecorded"] = 1;
			onset.push(
				`Issue のワークフロー工程が待ち (waiting) なのに、何を待っているかが記録されていない (工程「${task.workflow?.name ?? "?"}」)`,
			);
			resolve.push(
				`wait_unrecorded: 待っているものがあるなら task gate new --before ${id} --until <cmd:/external:/time:/changed:(タスク外のもの)> --by <満たす者> --expect <期間> でゲートとして記録する。本当は待っていないなら、担当エージェントに GitHub で Issue を工程に合うように動かさせる (agent send。DevHub はレーンを動かさない)。解決: ゲートが付くか、Issue が待ちの工程を出る`,
			);
		}
		if (task.overdueGates !== undefined && task.overdueGates.length > 0) {
			reasons.push("gate_overdue");
			for (const gate of task.overdueGates)
				marks[`gate_overdue g${String(gate.id)}`] = 1;
			onset.push(
				`前のゲートが予定を過ぎても満たされていない (${task.overdueGates.map((gate) => `gate=${String(gate.id)}`).join("、")})`,
			);
			resolve.push(
				...task.overdueGates.map(
					(gate) => `gate_overdue gate=${String(gate.id)}: ${gate.detail}`,
				),
			);
		}
		if (task.workflowUnmatched === true) {
			reasons.push("workflow_unmatched");
			marks["workflow_unmatched"] = 1;
			onset.push("現在の状態が Project のどの工程にも当てはまりません");
			resolve.push(
				`task show ${id} で事実を確認し、現在の状態を修正するか、設定された入口に task workflow enter ${id} で投入してください`,
			);
		}
		if (reasons.length === 0) continue;
		if (task.workflow !== undefined) {
			marks[`workflow ${task.workflow.name}`] = 1;
			onset.push(
				`工程「${task.workflow.name}」${task.workflow.instruction === undefined ? "" : `。${task.workflow.instruction}`}`,
			);
		}
		leader.set(task.id, {
			reasons,
			onset: onset.join("。"),
			detail: `対応が必要 (${reasons.join(", ")})。${resolve.join("。")}`,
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
			detail: `管理下のエージェントがどの開いたタスクにも紐づいていない。中身を読んで (agent read ${shortId(agent.id)}) 合うタスクに task bind するか、task new で作って bind する。要らなければ未 push の作業がないか聞いてから agent stop ${shortId(agent.id)}。解決: 開いたタスクに紐づくか、止まる`,
		};
		standings.set(agent.id, { settled: false, breach });
		needsAction.push({
			key: `agent ${agent.id}`,
			kind: "agent",
			agent: { id: agent.id, name: agent.name },
			ws: agent.ws,
			breach,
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
			...(need.resendMs === undefined ? {} : { resendMs: need.resendMs }),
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
		...(subject.resendMs === undefined ? {} : { resendMs: subject.resendMs }),
	};
}

/** A subject's onset, as the watch keeps it. */
interface Episode {
	readonly since: number;
	/** Bumped on each real change: a new edge, said again. */
	edge: number;
	/** What held at the last reading (`Breach.marks`). */
	marks: Readonly<Record<string, number>>;
}

function marksOf(breach: Breach): Readonly<Record<string, number>> {
	return breach.marks ?? { [breach.clause]: 1 };
}

/**
 * Whether `next` is a real change from `prev`: a mark that was not there
 * (a reason, a failing head, a gate), or a count past its high-water
 * mark (unresolved threads). A mark dropping out is not; it coming back is.
 */
export function refires(
	prev: Readonly<Record<string, number>>,
	next: Readonly<Record<string, number>>,
): boolean {
	return Object.entries(next).some(
		([mark, count]) => prev[mark] === undefined || count > prev[mark],
	);
}

export class InvariantWatch {
	/** Each subject that needs action now: its onset and its edges. */
	readonly #episodes = new Map<string, Episode>();
	#reading: InvariantReading = {
		needsAction: [],
		agents: new Map(),
		items: new Map(),
		leader: new Map(),
		observations: new Map(),
		known: false,
	};
	/**
	 * The reading's subjects by what their events are about (`subjectOf`):
	 * the reading itself, keyed as `#find` looks it up, made with it and
	 * replaced with it — not one scan of every subject per event asked of.
	 */
	#bySubject = new Map<string, NeedsActionSubject>();

	constructor(private readonly ports: InvariantWatchPorts) {}

	get reading(): InvariantReading {
		return this.#reading;
	}

	/**
	 * A new reading: since when each subject has stood, and whether it
	 * changed for real (`refires`) — a new edge.
	 */
	observe(reading: InvariantReading): void {
		const now = this.ports.now();
		this.#reading = reading;
		this.#bySubject = new Map();
		for (const one of reading.needsAction) {
			const subject = subjectOf(eventOf(one));
			// The first, as a scan in order would find.
			if (!this.#bySubject.has(subject)) this.#bySubject.set(subject, one);
		}
		const keys = new Set(reading.needsAction.map((one) => one.key));
		for (const key of [...this.#episodes.keys()])
			if (!keys.has(key)) this.#episodes.delete(key);
		for (const subject of reading.needsAction) {
			const marks = marksOf(subject.breach);
			const episode = this.#episodes.get(subject.key);
			if (episode === undefined) {
				this.#episodes.set(subject.key, {
					since: now,
					edge: 0,
					marks,
				});
				continue;
			}
			if (refires(episode.marks, marks)) episode.edge += 1;
			// A count keeps its high-water mark while it holds: only more
			// than ever in this episode is new.
			episode.marks = Object.fromEntries(
				Object.entries(marks).map(([mark, count]) => [
					mark,
					Math.max(count, episode.marks[mark] ?? 0),
				]),
			);
		}
	}

	/** What a delivery says of the invariant: one change per subject. */
	due(): readonly OrchestratorEvent[] {
		return this.#reading.needsAction.map((subject) => eventOf(subject));
	}

	#find(event: OrchestratorEvent): NeedsActionSubject | undefined {
		if (!isState(event)) return undefined;
		return this.#bySubject.get(subjectOf(event));
	}

	/**
	 * A change line's edge (`EventDelivery.edgeKey`): its onset, each real
	 * change since. A new one is said; the same one
	 * again is not (the facts under it — an agent's status, a detail's words
	 * — are `status`'s, not a reason to say it again). Undefined: the
	 * subject does not need action now.
	 */
	edge(event: OrchestratorEvent): string | undefined {
		const one = this.#find(event);
		if (one === undefined) return undefined;
		const episode = this.#episodes.get(one.key);
		return `${String(episode?.since ?? 0)} ${String(episode?.edge ?? 0)} ${one.breach.clause}`;
	}

	/**
	 * 「リトライ」 on its rule's escalation: the subject's edge moved on,
	 * its onset, as a new edge, so it is said again.
	 */
	restart(event: OrchestratorEvent): void {
		const one = this.#find(event);
		const episode = one === undefined ? undefined : this.#episodes.get(one.key);
		if (episode === undefined) return;
		episode.edge += 1;
	}

	/** The subject a state is about, as it stands now. */
	subject(event: OrchestratorEvent): NeedsActionSubject | undefined {
		return this.#find(event);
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
			since: this.#episodes.get(subject.key)?.since ?? this.ports.now(),
		};
	}

	/** Every subject that needs action now. */
	needsAction(): readonly NeedsActionView[] {
		return this.#reading.needsAction.map((subject) => this.#view(subject));
	}
}
