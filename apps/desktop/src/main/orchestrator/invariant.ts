/**
 * The invariant DevHub holds the orchestrator to, and the subjects that
 * break it: what the changes say (`STATE_TYPES`, `events.ts`;
 * `docs/orchestrator.md`, "The invariant").
 *
 * Everything is said about **tasks** (`model/tasks.ts`). Every open task
 * is in exactly one state, decided by one function (`taskStateOf`,
 * `model/taskState.ts`): 処理中, 確認中, 回答待ち, 待機 or 放置. A task needs handling (`task.needs_handling`, one state)
 * for every reason that holds: `not_blocked` (放置: its line says no agent
 * or agents stopped, the slots, what freed it — exempt while 待機 or with
 * an escalation open), `ci_failing` and `unresolved_comments` (its own
 * pull requests), `links_closed`, `gate_overdue` — the last four whatever
 * the task waits on — and `blocked_no_gate` (its cards blocked, no open
 * gate, no agent of it at work: 処理中 wins). A task whose cards hold it (`cardsStateOf`: blocked, or only
 * parked / not the person's) is 待機, so never `not_blocked` —
 * and only that (all cards closed is no hold: `not_blocked` says to raise
 * the completion report): `ci_failing`, `unresolved_comments`, `links_closed`,
 * `gate_overdue` hold whatever its state, and `blocked_no_gate` whatever it is but 処理中. Its delivery makes the task 確認中. Its own line does not count toward
 * the queues here, or the line would silence itself.
 *
 * Work outside tasks is said so it gets one:
 *
 * - **a managed agent** (the orchestrator is never one) bound to no open
 *   task: `agent.untasked`, whatever it is doing — the charter asks the
 *   orchestrator to give it a task, or stop it;
 * An item of the population — an open Issue or pull request of the
 * registered Projects assigned to the viewer — that no task's cards cover is
 * not said: DevHub makes it a task itself (`OrchestratorService.#adoptItems`).
 *
 * **The plan** adds its own subjects (`PlanNeed`, read by the service off
 * `model/plan.ts`): the external gates whose check is due (`gate.check`).
 *
 * A line names the subject and the clause, never its state: the state is
 * `devhub --tell task show` / `status`. A subject is said on its edges
 * (`InvariantWatch.edge`): its onset, a real change (`refires`), and the
 * ladder's one retry — never on a clock. The ladder (`InvariantWatch.ladder`)
 * turns neglect into one rule-based escalation, never into repetition.
 */

import { linkNamesItem } from "../../model/github.js";
import type { CardClass, CardsState } from "../../model/cardTree.js";
import { agentAtWork } from "../../model/domain.js";
import { injected } from "../../model/injectedTexts.js";
import { isUnconfirmed, taskStateOf } from "../../model/taskState.js";
import type { TaskStatus } from "../../model/tasks.js";
import {
	breachWords,
	stateTypeOf,
	isState,
	needsActionWords,
	shortId,
	subjectOf,
	type Breach,
	type NeedsHandlingReason,
	type StateEvent,
	type EventAgent,
	type EventItem,
	type EventTask,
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
	/** Its lane (Status) on each registered Project it is on; empty: on none. */
	readonly projects: readonly {
		readonly project: string;
		readonly lane: string | null;
		/** The lane's option id: kept as read. */
		readonly laneId?: string;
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
	 * Its pull request: a pull request item's own; an Issue's, the one that
	 * closes it (the open one, else the latest).
	 */
	readonly pull?: PullFacts;
	/** Its GitHub node id: what a write about it names. */
	readonly nodeId?: string;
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
	/** Derived: `answer` while an escalation on it is open. */
	readonly status: Exclude<TaskStatus, "done">;
	readonly links: readonly string[];
	/** Its bound agents, by id (open or not). */
	readonly agents: readonly string[];
	/** Its open escalations, by id. */
	readonly escalations: readonly number[];
	/**
	 * A start or an instruction given for it, its agent not at work yet
	 * (`Task.queuedStart`): 処理中, whether it waits for a slot or not
	 * (`taskStateOf`).
	 */
	readonly startGiven?: boolean;
	/** 処理中 by the queue book (an admitted start too); absent: read off its agents. */
	readonly atWork?: boolean;
	/**
	 * A handler (a fork) is on a delivery about it now, other than
	 * its own `task.needs_handling` line: 確認中.
	 */
	readonly handling?: boolean;
	/** A handler made it and is still at it (`TaskStateFacts.made`). */
	readonly made?: boolean;
	/**
	 * A delivery about it waits in the event queue, other than its own
	 * `task.needs_handling` line: 確認中, whether it waits for a handler or not.
	 */
	readonly delivery?: boolean;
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
	 * Every Issue and pull request of its lane set is closed
	 * (`links_closed`): which closed, in words.
	 */
	readonly linksClosed?: string;
	/**
	 * A start held for it failed to launch (`start_failed`): why, in words.
	 */
	readonly startFailed?: string;
	/**
	 * Its cards (`model/cardTree.ts`): the lane set by key, each card's class
	 * (undefined: not read), and its standing from them. Absent: none read
	 * (its links alone, as a plain task).
	 */
	readonly cards?: {
		readonly laneSet: readonly string[];
		readonly classes: ReadonlyMap<string, CardClass | undefined>;
		readonly state: CardsState;
		/** Its open pull requests under a closed Issue (`owner/repo#N`): `pr_under_closed_issue`. */
		readonly orphans?: readonly {
			readonly pr: string;
			readonly issue: string;
		}[];
	};
	/** Its cards are blocked, no open gate is before it and no agent of it is at work (`blocked_no_gate`). */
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
	/** `task <id>`, `item <url key>`, `agent <id>` or `plan <key>`. */
	readonly key: string;
	readonly kind: "task" | "issue" | "pr" | "agent" | "plan";
	readonly task?: EventTask;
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
	/**
	 * An escalation is open on it (its task's, or one it is the contact of):
	 * the ladder sends nothing more — the person has it.
	 */
	readonly escalated?: boolean;
}

/** How an agent stands, for its row, `agent status` and `status`. */
export interface AgentStanding {
	readonly settled: boolean;
	/** The clause it fails, when it is its own subject (`no_task`). */
	readonly breach?: Breach;
	/** The open task it is bound to. */
	readonly task?: number;
	/** That task's clause, when the task needs action. */
	readonly taskBreach?: Breach;
}

/** How an item stands, for `status`. */
export interface ItemStanding {
	readonly key: string;
	readonly facts: ItemFacts;
	readonly inPopulation: boolean;
	/** The open tasks whose cards it is. */
	readonly tasks: readonly number[];
}

export interface InvariantReading {
	readonly needsAction: readonly NeedsActionSubject[];
	readonly agents: ReadonlyMap<string, AgentStanding>;
	/** Every item read, by its URL key. */
	readonly items: ReadonlyMap<string, ItemStanding>;
	/** Each open task's clause, when it needs action. */
	readonly tasks: ReadonlyMap<number, Breach>;
	/** The population is known (GitHub's items read in full). */
	readonly known: boolean;
}

/** An item URL, compared without case, a trailing slash or a fragment. */
export function issueUrlKey(url: string): string {
	return url
		.trim()
		.replace(/[#?].*$/u, "")
		.replace(/\/+$/u, "")
		.toLowerCase();
}

/**
 * An Issue's or pull request's link key: its URL without what follows its
 * number (`/files`, `#issuecomment-…`). Undefined for any other link.
 */
export function itemLinkKey(link: string): string | undefined {
	const item = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/(?:pull|issues)\/\d+/iu.exec(
		link.trim(),
	);
	return item === null ? undefined : issueUrlKey(item[0]);
}

/** At work, by the one rule (`agentAtWork`), and not stopping. */
function atWork(agent: InvariantAgent): boolean {
	return (
		!agent.stopping && (agentAtWork(agent.status) || agent.sending === true)
	);
}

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

function itemFacts(item: ItemFacts): string[] {
	return [
		`state=${item.state}`,
		`assigned=${item.assignedToMe ? "yes" : "no"}`,
		...item.projects.map((one) => `lane=${one.project}:${one.lane ?? "none"}`),
		...pullFacts(item.pull),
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
	const taskBreaches = new Map<number, Breach>();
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
	// Its cards: the lane set when read, else its own links.
	const cardKeys = (task: InvariantTask) =>
		task.cards?.laneSet ??
		task.links.flatMap((link) => {
			const key = itemLinkKey(link);
			return key === undefined ? [] : [key];
		});
	const linkedItems = (task: InvariantTask) =>
		cardKeys(task).flatMap((key) => {
			const item = byKey.get(key);
			return item === undefined ? [] : [item];
		});
	const facts = (task: InvariantTask, on: readonly InvariantAgent[]) => [
		`status=${task.status}`,
		`agents=${on.length === 0 ? "none" : on.map((agent) => `${shortId(agent.id)}:${agent.stopping ? "stopping" : agent.status}`).join(",")}`,
		...linkedItems(task).flatMap((item) => [
			itemToken(item.kind, item.item),
			...itemFacts(item),
		]),
		...on.flatMap((agent) =>
			agent.pull === undefined
				? []
				: [`ws=${agent.ws}`, ...pullFacts(agent.pull)],
		),
		task.escalations.length === 0
			? "no escalation"
			: task.escalations.map((one) => `!${String(one)}`).join(","),
	];
	// The tasks.
	for (const task of tasks) {
		const on = task.agents.flatMap((id) => {
			const agent = agentById.get(id);
			return agent === undefined ? [] : [agent];
		});
		// The one function decides (`taskStateOf`): `not_blocked` is a task
		// in no queue (no state) — nothing but its own line on it, which is
		// queued in this same step, so it goes straight to 確認中. The other reasons hold whatever
		// the task waits on (a gate, a question): they are its own work's.
		const state = taskStateOf({
			done: false,
			atWork: task.atWork ?? on.some(atWork),
			handling: task.handling === true,
			made: task.made === true,
			answer: task.status === "answer",
			...(task.startGiven === true ? { startGiven: true } : {}),
			...(task.delivery === true ? { delivery: true } : {}),
			waiting: task.status === "waiting",
			...(task.cards === undefined ? {} : { cards: task.cards.state }),
		});
		const id = String(task.id);
		const reasons: NeedsHandlingReason[] = [];
		const onset: string[] = [];
		const resolve: string[] = [];
		const marks: Record<string, number> = {};
		let inFlight: string | undefined;
		const orphans = task.cards?.orphans ?? [];
		// All closed but a PR still open under a closed Issue: not done, and
		// no completion report is asked — `pr_under_closed_issue` says it.
		if (
			isUnconfirmed(state) &&
			!(task.cards?.state.kind === "closed" && orphans.length > 0)
		) {
			reasons.push("not_blocked");
			marks["not_blocked"] = 1;
			// The same line whether the run slots are free or full: the queue is
			// transparent (`docs/orchestrator.md`). A start given for it
			// (`agent new --task`) takes it out of 放置 either way: 処理中.
			onset.push(
				on.length === 0
					? "担当のエージェントがいない"
					: `担当 (${on.map((agent) => `agent=${shortId(agent.id)}:${agent.stopping ? "stopping" : agent.status}`).join(", ")}) が止まった`,
				on.length === 0
					? `実行できる: agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id} で担当を起動する (実行枠が埋まっていても断られず、DevHub が空き次第起動する)`
					: "実行できる",
			);
			if (task.cards?.state.kind === "closed")
				resolve.push(
					injected("cards_closed", {
						ID: id,
						WHO:
							on.length === 0
								? ""
								: `担当 (${on.map((agent) => `agent=${shortId(agent.id)}`).join(", ")}) に`,
					}),
				);
			else
				resolve.push(
					`not_blocked: ${
						on.length === 0
							? `実行できるのに担当のエージェントがいない。エージェントを付けて進める (agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id}、前のエージェントを続けるなら agent resume %${id})`
							: `担当 (${on.map((agent) => `agent=${shortId(agent.id)}`).join(", ")}) が止まっていて、誰も進めていない。様子を読んで (agent read) 続きを指示する (agent send / agent resume %${id}) か、付け替える (agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id})`
					}。もう要らなければ task done ${id} --note "<結果か理由>"${
						task.voidGates === undefined || task.voidGates.length === 0
							? ""
							: `。満たす者 (--by) がこのタスクかその後のタスクのゲートは無効 (${task.voidGates.map((g) => `gate=${String(g)}`).join(", ")}: 待っても誰も満たさないので待たずに進める)`
					}。解決: 担当のどれかが作業中になるか、起動を預けるか、ゲートかエスカレーションで待つ形にするか、タスクが完了する`,
				);
		}
		// Its own pull requests: every one of its cards (its lane set,
		// whatever their class: only `not_blocked` is silenced by a held
		// task's state), and its agents' (auto-linked).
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
		for (const agent of on)
			if (agent.pull !== undefined) {
				const key =
					agent.pull.url === undefined
						? `ws ${agent.ws} #${String(agent.pull.number)}`
						: issueUrlKey(agent.pull.url);
				if (!pulls.has(key))
					pulls.set(key, {
						ref: agent.pull.url ?? `#${String(agent.pull.number)}`,
						pull: agent.pull,
					});
			}
		const open = [...pulls]
			.map(([key, one]) => ({ key, ...one }))
			.filter((one) => one.pull.state === "open" || one.pull.state === "draft");
		const failing = open.filter((one) => one.pull.checks === "failing");
		const running = open.filter((one) => one.pull.checks === "pending");
		if (failing.length > 0) {
			reasons.push("ci_failing");
			for (const one of failing)
				marks[`ci_failing ${one.key}@${one.pull.head ?? "?"}`] = 1;
			onset.push(
				`自分の PR のチェックが失敗している (${failing.map((one) => `${one.ref}${one.pull.head === undefined ? "" : ` head ${one.pull.head.slice(0, 7)}`}`).join("、")})`,
			);
			resolve.push(
				`ci_failing: 担当エージェントに失敗したチェックを読ませて直させる (agent send / agent resume %${id}、いなければ agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id})。解決: 各 PR の head のチェックが通る`,
			);
		}
		if (running.length > 0)
			inFlight = `CI が実行中 (${running.map((one) => one.ref).join("、")})`;
		const unresolved = open.filter((one) => one.pull.unresolved > 0);
		if (unresolved.length > 0) {
			reasons.push("unresolved_comments");
			for (const one of unresolved)
				marks[`unresolved_comments ${one.key}`] = one.pull.unresolved;
			onset.push(
				`自分の PR に未解決のレビュースレッドがある (${unresolved.map((one) => `${one.ref}: ${String(one.pull.unresolved)} 件`).join("、")})`,
			);
			resolve.push(
				"unresolved_comments: 担当エージェントにスレッドを読ませ、直すか返信して解決させる。マスターの判断が要るものだけエスカレーション。解決: 未解決のスレッドが 0 になる",
			);
		}
		if (orphans.length > 0) {
			reasons.push("pr_under_closed_issue");
			for (const one of orphans)
				marks[`pr_under_closed_issue ${one.pr} ${one.issue}`] = 1;
			const pairs = orphans
				.map((one) => `PR ${one.pr} (Issue ${one.issue})`)
				.join("、");
			onset.push(`閉じた Issue の下に開いた PR がある (${pairs})`);
			resolve.push(injected("pr_under_closed_issue", { ID: id, PAIRS: pairs }));
		}
		if (task.linksClosed !== undefined) {
			reasons.push("links_closed");
			marks["links_closed"] = 1;
			onset.push(
				`${task.linksClosed}: このタスクがリンクしたものがこれですべて閉じた`,
			);
			resolve.push(
				`links_closed: task show ${id} で確かめ、終わっていれば task done ${id} --note "<結果>"、対象が変わったなら task link / task unlink、続きがあるなら Issue に起票して (gh issue create) task link ${id} <URL> (Issue はタスクに 1 つ: もうあれば task new --link <URL> で続きのタスクにする)。解決: 完了するか、開いた Issue / PR がリンクされる`,
			);
		}
		if (task.startFailed !== undefined) {
			reasons.push("start_failed");
			marks["start_failed"] = 1;
			onset.push(`預けた起動が失敗した: ${task.startFailed}`);
			resolve.push(
				`start_failed: 預けた起動は枠が空いて実行したときに失敗した。引数の誤りではない (引数は預けたときに確かめてある)。理由を読み、プロセスの起動の失敗なら同じ起動をもう一度頼み、外の状況が変わった (Workspace が閉じたなど) なら状況に合わせて頼み直す。解決: 新しい起動が預けられるか、担当エージェントが付くか、タスクが完了する`,
			);
		}
		if (task.blockedNoGate === true) {
			reasons.push("blocked_no_gate");
			marks["blocked_no_gate"] = 1;
			onset.push(
				`Issue のワークフロー工程が待ち (waiting) なのに、何を待っているかが記録されていない (工程「${task.workflow?.name ?? "?"}」)`,
			);
			resolve.push(
				`blocked_no_gate: 待っているものがあるなら task gate new --before ${id} --until <cmd:/external:/time:/changed:(タスク外のもの)> --by <満たす者> --expect <期間> でゲートとして記録する。本当は待っていないなら、担当エージェントに GitHub で Issue を工程に合うように動かさせる (agent send。DevHub はレーンを動かさない)。解決: ゲートが付くか、Issue が待ちの工程を出る`,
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
		// Every live member it had gone: a mark of its own, so losing them is
		// said again (who acts is the loop's: `OrchestratorService.#sweep`).
		if (
			on.length === 0 &&
			task.agents.length > 0 &&
			reasons.includes("not_blocked")
		)
			marks["lost_assignment"] = 1;
		if (task.workflow !== undefined) {
			marks[`workflow ${task.workflow.name}`] = 1;
			onset.push(
				`工程「${task.workflow.name}」${task.workflow.instruction === undefined ? "" : `。${task.workflow.instruction}`}`,
			);
		}
		const breach: Breach = {
			clause: "needs_handling",
			reasons,
			onset: onset.join("。"),
			detail: `対応が必要 (${reasons.join(", ")})。${resolve.join("。")}`,
			...(task.workflow === undefined ? {} : { workflow: task.workflow }),
			...(task.workflowUnmatched === true ||
			(task.workflow !== undefined &&
				on.length === 0 &&
				reasons.includes("not_blocked"))
				? { workflowNeedsLeader: true as const }
				: {}),
			marks,
			...(failing.length === 0 && unresolved.length === 0
				? {}
				: {
						pullRequests: {
							failingChecks: failing.map((one) => {
								const ref = one.pull.url ?? one.ref;
								return one.pull.head === undefined
									? ref
									: `${ref} (head ${one.pull.head.slice(0, 7)})`;
							}),
							unresolvedThreads: unresolved.map(
								(one) => one.pull.url ?? one.ref,
							),
						},
					}),
			...(inFlight === undefined ? {} : { inFlight }),
		};
		taskBreaches.set(task.id, breach);
		needsAction.push({
			key: `task ${String(task.id)}`,
			kind: "task",
			task: { id: task.id, title: task.title },
			...(on[0] === undefined ? {} : { ws: on[0].ws }),
			breach,
			facts: facts(task, on),
			...(task.escalations.length === 0 ? {} : { escalated: true }),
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
		const taskBreach =
			task === undefined ? undefined : taskBreaches.get(task.id);
		// Its own escalation stands for it: the person has it.
		if (!agent.managed || task !== undefined || agent.escalated === true) {
			standings.set(agent.id, {
				settled: taskBreach === undefined,
				...(task === undefined ? {} : { task: task.id }),
				...(taskBreach === undefined ? {} : { taskBreach }),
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
		tasks: taskBreaches,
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
	readonly kind: "task" | "issue" | "pr" | "agent" | "plan";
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
		subject.kind === "task"
			? { kind: "task", task: subject.task! }
			: subject.kind === "agent"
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

/** What the ladder does after a fruitless handler pass (`InvariantWatch.ladder`). */
export type LadderStep = "retry";

/** A subject's onset, as the watch keeps it. */
interface Episode {
	readonly since: number;
	/** Bumped on each real change: a new edge, said again. */
	edge: number;
	/** What held at the last reading (`Breach.marks`). */
	marks: Readonly<Record<string, number>>;
	/** 0: onset said; 1: retried, and again each time a pass ends fruitless. */
	step: 0 | 1;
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
	/** Each subject that needs action now: its onset and its ladder. */
	readonly #episodes = new Map<string, Episode>();
	#reading: InvariantReading = {
		needsAction: [],
		agents: new Map(),
		items: new Map(),
		tasks: new Map(),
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
	 * changed for real (`refires`) — a new edge, its ladder back at the
	 * onset.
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
					step: 0,
				});
				continue;
			}
			if (refires(episode.marks, marks)) {
				episode.edge += 1;
				episode.step = 0;
			}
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
		return this.#reading.needsAction.map((subject) => {
			const event = eventOf(subject);
			return this.#episodes.get(subject.key)?.step === 1
				? { ...event, retry: true as const }
				: event;
		});
	}

	#find(event: OrchestratorEvent): NeedsActionSubject | undefined {
		if (!isState(event)) return undefined;
		return this.#bySubject.get(subjectOf(event));
	}

	/**
	 * A change line's edge (`EventDelivery.edgeKey`): its onset, each real
	 * change since, and the ladder's retry. A new one is said; the same one
	 * again is not (the facts under it — an agent's status, a detail's words
	 * — are `status`'s, not a reason to say it again). Undefined: the
	 * subject does not need action now.
	 */
	edge(event: OrchestratorEvent): string | undefined {
		const one = this.#find(event);
		if (one === undefined) return undefined;
		const episode = this.#episodes.get(one.key);
		return `${String(episode?.since ?? 0)} ${String(episode?.edge ?? 0)} ${one.breach.clause}${(episode?.step ?? 0) >= 1 ? " retry" : ""}`;
	}

	/**
	 * The ladder, after a handler's pass on `event` ended with its subject
	 * still standing and nothing moved (no agent run or queued, no
	 * escalation raised): `retry` at once, for a fresh handler, and again
	 * each time a pass ends fruitless, without limit — never while a
	 * delivery is outstanding (the state is 確認中 then, so no pass has
	 * ended) — and DevHub never raises an escalation for inactivity. Nothing while it is
	 * being worked on mechanically (`Breach.inFlight`: the outcome decides)
	 * or while an escalation is open on it (the person has it).
	 */
	ladder(event: OrchestratorEvent): LadderStep | undefined {
		const one = this.#find(event);
		if (one === undefined) return undefined;
		const episode = this.#episodes.get(one.key);
		if (episode === undefined) return undefined;
		if (one.breach.inFlight !== undefined || one.escalated === true)
			return undefined;
		// Each repeat is a new edge: said again.
		if (episode.step === 1) episode.edge += 1;
		episode.step = 1;
		return "retry";
	}

	/**
	 * 「リトライ」 on its rule's escalation: the subject's ladder back at
	 * its onset, as a new edge, so it is said again.
	 */
	restart(event: OrchestratorEvent): void {
		const one = this.#find(event);
		const episode = one === undefined ? undefined : this.#episodes.get(one.key);
		if (episode === undefined) return;
		episode.edge += 1;
		episode.step = 0;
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
