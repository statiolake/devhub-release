/**
 * The invariant DevHub holds the orchestrator to, and the subjects that
 * break it: what the changes say (`STATE_TYPES`, `events.ts`;
 * `docs/orchestrator.md`, "The invariant").
 *
 * Everything is said about **tasks** (`model/tasks.ts`). Every open task
 * is in exactly one state, decided by one function (`taskStateOf`,
 * `model/taskState.ts`): 処理中, 確認中, 回答待ち, 処理待ち, 確認待ち,
 * 待機 or 放置. A task needs handling (`task.needs_handling`, one state)
 * for every reason that holds: `not_blocked` (放置: its line says no agent
 * or agents stopped, the slots, what freed it — exempt while 待機 or with
 * an escalation open), `ci_failing` and `unresolved_comments` (its own
 * pull requests), `links_closed`, `gate_overdue` — the last four whatever
 * the task waits on. Its delivery makes the task 確認待ち. Its own line does not count toward
 * the queues here, or the line would silence itself.
 *
 * Work outside tasks is said so it gets one:
 *
 * - **a managed agent** (the orchestrator is never one) bound to no open
 *   task: `agent.untasked`, whatever it is doing — the charter asks the
 *   orchestrator to give it a task, or stop it;
 * - **an item of the population** — an open Issue or pull request of the
 *   registered Projects (`[orchestrator.github] projects`) assigned to the
 *   viewer (`githubItems.ts`) — that no open task links: `item.unowned`. One an
 *   agent the person started is on (meta `issue=` naming it, an unmanaged
 *   agent) is the person's own, and left out.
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

import { itemRef } from "../../model/gateConditions.js";
import {
	quietLaneOf,
	type QuietLane,
} from "../../model/orchestratorSettings.js";
import { agentAtWork } from "../../model/domain.js";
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
	/**
	 * Whether it is the person's: assigned to them, or one unit with an item
	 * that is (an Issue and the pull requests linked to it are one unit:
	 * assignment on either side counts for both).
	 */
	readonly assignedToMe: boolean;
	/** It is not assigned itself: the linked item that is, by URL. */
	readonly assignedVia?: string;
	/** The other items of its unit, by key (`issueUrlKey`). */
	readonly linked?: readonly string[];
	/** Its unit's links are not known in full: why (a gate on it is refused). */
	readonly linksUnknown?: string;
	/** Its lane (Status) on each registered Project it is on; empty: on none. */
	readonly projects: readonly {
		readonly project: string;
		readonly lane: string | null;
		/** The lane's option id: a quiet lane matches by it when it has one. */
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
	/** Derived: `answer` while an escalation on it is open. */
	readonly status: Exclude<TaskStatus, "done">;
	readonly links: readonly string[];
	/** Its bound agents, by id (open or not). */
	readonly agents: readonly string[];
	/** Its open escalations, by id. */
	readonly escalations: readonly number[];
	/**
	 * What was before it in the plan, all satisfied (`task=12 完了`,
	 * `gate=3 met (…)`): what freed it, told when `task.needs_handling` begins.
	 */
	readonly freedBy?: readonly string[];
	/**
	 * Its place in the agent start queue (`Task.queuedStart`), when a start
	 * of it is queued: 処理待ち (`taskStateOf`).
	 */
	readonly startOrder?: number;
	/** 処理中 by the queue book (an admitted start too); absent: read off its agents. */
	readonly atWork?: boolean;
	/**
	 * A handler (fork or scratch) is on a delivery about it now, other than
	 * its own `task.needs_handling` line: 確認中.
	 */
	readonly handling?: boolean;
	/**
	 * Its first delivery's place in the event queue, other than its own
	 * `task.needs_handling` line: 確認待ち.
	 */
	readonly eventOrder?: number;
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
	 * Every Issue and pull request it links is closed (`links_closed`): which
	 * closed, in words.
	 */
	readonly linksClosed?: string;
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
	/**
	 * The run queue's head, as many as there are free slots
	 * (`OrchestratorService.runQueue`): what the `task.needs_handling` line says —
	 * its turn has come, or the slots are full and a start should be held
	 * for it. Every runnable task with nobody on it is said either way.
	 */
	readonly scheduled?: ReadonlySet<number>;
	/** The slots, for the line: how many run, of how many. */
	readonly slots?: { readonly running: number; readonly limit: number };
	/**
	 * The person's quiet lanes (`[orchestrator.github] quiet_lanes`): a
	 * task whose Project items are all in one is told to be parked behind a
	 * lane gate (`parkedOnBoard`).
	 */
	readonly quietLanes?: readonly QuietLane[];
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

/**
 * Where an item stands against the quiet lanes, as read: `quiet` (open,
 * in one, with its name), `out` (on a registered Project but closed, or
 * in no quiet lane: its lane, or none), `none` (read as on no registered
 * Project), or `unknown` (not read, or its Projects not all given).
 */
export type LaneStanding =
	| { readonly kind: "quiet"; readonly lane: string }
	| { readonly kind: "out"; readonly why: string }
	| { readonly kind: "none" }
	| { readonly kind: "unknown" };

export function laneStanding(
	item: ItemFacts | undefined,
	lanes: readonly QuietLane[],
): LaneStanding {
	if (item === undefined) return { kind: "unknown" };
	if (item.projects.length === 0)
		return item.projectsPartial === true
			? { kind: "unknown" }
			: { kind: "none" };
	if (item.state !== "open")
		return {
			kind: "out",
			why: `${item.state === "merged" ? "マージされた" : "閉じた"}`,
		};
	const lane = quietLaneOf(item.projects, lanes);
	if (lane !== undefined) return { kind: "quiet", lane: lane.status };
	const now = item.projects
		.map((one) => one.lane)
		.filter((one) => one !== null);
	return {
		kind: "out",
		why: now.length === 0 ? "Status が未設定" : `「${now.join("」「")}」にある`,
	};
}

/**
 * Whether task `task` is parked by the person on the board: of the items
 * it links, those on a registered Project decide — every one of them open
 * and in a quiet lane, and at least one. An item read as on no registered
 * Project (a pull request, as a rule) is passed over. One not read, or
 * read with its Projects not all known, may be on one: no proof, so not
 * parked. Gives those items (URLs) and their lanes; undefined when not.
 */
export function parkedOnBoard(
	task: { readonly links: readonly string[] },
	byKey: ReadonlyMap<string, ItemFacts>,
	lanes: readonly QuietLane[],
):
	| { readonly items: readonly string[]; readonly lanes: readonly string[] }
	| undefined {
	if (lanes.length === 0) return undefined;
	const items: string[] = [];
	const names: string[] = [];
	for (const link of task.links) {
		const key = itemLinkKey(link);
		if (key === undefined) continue;
		const item = byKey.get(key);
		const standing = laneStanding(item, lanes);
		if (standing.kind === "none") continue;
		if (standing.kind !== "quiet") return undefined;
		items.push(item!.item.url ?? link);
		if (!names.includes(standing.lane)) names.push(standing.lane);
	}
	return items.length === 0 ? undefined : { items, lanes: names };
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
	/** The open tasks that link it. */
	readonly tasks: readonly number[];
	/** The clause it fails, when it is in the population and needs a task. */
	readonly breach?: Breach;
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

function inPopulation(item: ItemFacts): boolean {
	return item.state === "open" && item.assignedToMe && item.projects.length > 0;
}

/**
 * The hint on a parked task's line: its cards are where the person put
 * them, so it waits behind a lane gate instead of being driven.
 */
export function laneHint(
	task: string,
	parked: {
		readonly items: readonly string[];
		readonly lanes: readonly string[];
	},
): string {
	return `リンクしたカードがすべて静観レーン (${parked.lanes.join("、")}) にある: 人が置いたものなので、選択肢として task gate new --before ${task} ${parked.items.map((url) => `--until lane-left:${/\/pull\//u.test(url) ? url : itemRef(url)}`).join(" ")} で静観ゲートを付けて待つ (カードがレーンを出たら満たされて削除され、また届く)`;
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
	const linkedItems = (task: InvariantTask) =>
		task.links.flatMap((link) => {
			const key = itemLinkKey(link);
			const item = key === undefined ? undefined : byKey.get(key);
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
		`esc=${task.escalations.length === 0 ? "none" : task.escalations.join(",")}`,
	];
	// The tasks.
	for (const task of tasks) {
		const on = task.agents.flatMap((id) => {
			const agent = agentById.get(id);
			return agent === undefined ? [] : [agent];
		});
		// The one function decides (`taskStateOf`): `not_blocked` is a task
		// in no queue (no state) — nothing but its own line on it, which is
		// queued in this same step, so it goes straight to 確認待ち. The other reasons hold whatever
		// the task waits on (a gate, a question): they are its own work's.
		const state = taskStateOf({
			done: false,
			atWork: task.atWork ?? on.some(atWork),
			handling: task.handling === true,
			answer: task.status === "answer",
			...(task.startOrder === undefined ? {} : { startOrder: task.startOrder }),
			...(task.eventOrder === undefined ? {} : { eventOrder: task.eventOrder }),
			waiting: task.status === "waiting",
		});
		const id = String(task.id);
		const reasons: NeedsHandlingReason[] = [];
		const onset: string[] = [];
		const resolve: string[] = [];
		const marks: Record<string, number> = {};
		let inFlight: string | undefined;
		if (isUnconfirmed(state)) {
			reasons.push("not_blocked");
			marks["not_blocked"] = 1;
			// Past the free slots it is said too: nobody moves a task by its
			// waiting its turn. Queueing a start for it (`agent new --task`:
			// 処理待ち) is what takes it out of 放置.
			const pastSlots =
				on.length === 0 &&
				input.scheduled !== undefined &&
				!input.scheduled.has(task.id);
			const slots =
				input.slots === undefined
					? undefined
					: `実行中 ${String(input.slots.running)}/${String(input.slots.limit)}`;
			onset.push(
				...(task.freedBy === undefined || task.freedBy.length === 0
					? []
					: [
							`前に置いたものがすべて満たされて実行できるようになった (${task.freedBy.join("、")})`,
						]),
				on.length === 0
					? "担当のエージェントがいない"
					: `担当 (${on.map((agent) => `agent=${shortId(agent.id)}:${agent.stopping ? "stopping" : agent.status}`).join(", ")}) が止まった`,
				slots === undefined
					? "実行できる"
					: on.length > 0
						? `実行枠 ${slots}`
						: pastSlots
							? `実行できるが実行枠は埋まっている (${slots})。順番を待つだけでは誰も動かさない: agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id} で起動を預ければ、枠が空き次第 DevHub が起動する (処理待ち)`
							: `実行枠が空いていて、待ち行列でこのタスクの番になった (${slots})`,
			);
			const parked = parkedOnBoard(task, byKey, input.quietLanes ?? []);
			resolve.push(
				`not_blocked: ${
					on.length === 0
						? `実行できるのに担当のエージェントがいない。エージェントを付けて進める (agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id}、前のエージェントを続けるなら agent resume task=${id})`
						: `担当 (${on.map((agent) => `agent=${shortId(agent.id)}`).join(", ")}) が止まっていて、誰も進めていない。様子を読んで (agent read) 続きを指示する (agent send / agent resume task=${id}) か、付け替える (agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id})`
				}。もう要らなければ task done ${id} --note "<結果か理由>"${parked === undefined ? "" : `。${laneHint(id, parked)}`}${
					task.voidGates === undefined || task.voidGates.length === 0
						? ""
						: `。満たす者 (--by) がこのタスクかその後のタスクのゲートは無効 (${task.voidGates.map((g) => `gate=${String(g)}`).join(", ")}: 待っても誰も満たさないので待たずに進める)`
				}。解決: 担当のどれかが作業中になるか、起動を預けるか、ゲートかエスカレーションで待つ形にするか、タスクが完了する`,
			);
		}
		// Its own pull requests: linked ones assigned to the person, and its
		// agents' (auto-linked).
		const pulls = new Map<string, { ref: string; pull: PullFacts }>();
		for (const item of linkedItems(task))
			if (item.kind === "pr" && item.pull !== undefined && item.assignedToMe)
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
		const open = [...pulls.values()].filter(
			(one) => one.pull.state === "open" || one.pull.state === "draft",
		);
		const failing = open.filter((one) => one.pull.checks === "failing");
		const running = open.filter((one) => one.pull.checks === "pending");
		if (failing.length > 0) {
			reasons.push("ci_failing");
			for (const one of failing)
				marks[`ci_failing ${one.ref}@${one.pull.head ?? "?"}`] = 1;
			onset.push(
				`自分の PR のチェックが失敗している (${failing.map((one) => `${one.ref}${one.pull.head === undefined ? "" : ` head ${one.pull.head.slice(0, 7)}`}`).join("、")})`,
			);
			resolve.push(
				`ci_failing: 担当エージェントに失敗したチェックを読ませて直させる (agent send / agent resume task=${id}、いなければ agent new --task ${id}、Issue をリンクしていれば issue assign <URL> --task ${id})。解決: 各 PR の head のチェックが通る`,
			);
		}
		if (running.length > 0)
			inFlight = `CI が実行中 (${running.map((one) => one.ref).join("、")})`;
		const unresolved = open.filter((one) => one.pull.unresolved > 0);
		if (unresolved.length > 0) {
			reasons.push("unresolved_comments");
			for (const one of unresolved)
				marks[`unresolved_comments ${one.ref}`] = one.pull.unresolved;
			onset.push(
				`自分の PR に未解決のレビュースレッドがある (${unresolved.map((one) => `${one.ref}: ${String(one.pull.unresolved)} 件`).join("、")})`,
			);
			resolve.push(
				"unresolved_comments: 担当エージェントにスレッドを読ませ、直すか返信して解決させる。人の判断が要るものだけエスカレーション。解決: 未解決のスレッドが 0 になる",
			);
		}
		if (task.linksClosed !== undefined) {
			reasons.push("links_closed");
			marks["links_closed"] = 1;
			onset.push(
				`${task.linksClosed}: このタスクがリンクしたものがこれですべて閉じた`,
			);
			resolve.push(
				`links_closed: task show ${id} で確かめ、終わっていれば task done ${id} --note "<結果>"、対象が変わったなら task link / task unlink、続きがあるなら Issue に起票して (gh issue create) task link ${id} <URL>。解決: 完了するか、開いた Issue / PR がリンクされる`,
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
		if (reasons.length === 0) continue;
		const breach: Breach = {
			clause: "needs_handling",
			reasons,
			onset: onset.join("。"),
			detail: `対応が必要 (${reasons.join(", ")})。${resolve.join("。")}`,
			marks,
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
	// The items: in the population, and no open task links them. Each
	// task's links read once: by item key, the tasks that link it (in the
	// tasks' order).
	const linkers = new Map<string, Set<number>>();
	tasks.forEach((task, index) => {
		for (const link of task.links) {
			const key = itemLinkKey(link);
			if (key === undefined) continue;
			const set = linkers.get(key);
			if (set === undefined) linkers.set(key, new Set([index]));
			else set.add(index);
		}
	});
	for (const [key, item] of byKey) {
		// An Issue and its linked pull requests are one unit: a task linking
		// any of them owns all.
		const unit = new Set([key, ...(item.linked ?? [])]);
		const indexes = new Set<number>();
		for (const one of unit)
			for (const index of linkers.get(one) ?? []) indexes.add(index);
		const linking = [...indexes]
			.sort((a, b) => a - b)
			.map((index) => tasks[index]!.id);
		const population = inPopulation(item);
		const own = agents.some(
			(agent) =>
				!agent.managed &&
				agent.issue !== undefined &&
				unit.has(issueUrlKey(agent.issue)),
		);
		const breach: Breach | undefined =
			population && linking.length === 0 && !own
				? {
						clause: "unowned",
						detail: `自分に割り当てられた ${item.kind === "pr" ? "pull request" : "Issue"} を扱う開いたタスクがない。自分に割り当てられたものは、扱わずに置くと忘れられる: すぐやらないものも必ずタスクにし、いつやるかは待ち行列の順と同時実行数に任せる。タスクにして計画に置き (task new --title … --link ${item.item.url ?? issueToken(item.item)} --before <ゴール> か --deadline)、順番を付ける (task order)。合うタスクがあるなら task link する。解決: 開いたタスクがリンクするか、アイテムが閉じる`,
					}
				: undefined;
		itemStandings.set(key, {
			key,
			facts: item,
			inPopulation: population,
			tasks: linking,
			...(breach === undefined ? {} : { breach }),
		});
		if (breach === undefined) continue;
		needsAction.push({
			key: `item ${key}`,
			kind: item.kind,
			item: item.item,
			breach,
			facts: itemFacts(item),
		});
	}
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
	readonly dispatch: (event: OrchestratorEvent) => void;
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
export type LadderStep = "retry" | "escalate";

/** A subject's onset, as the watch keeps it. */
interface Episode {
	readonly since: number;
	/** Bumped on each real change: a new edge, said again. */
	edge: number;
	/** What held at the last reading (`Breach.marks`). */
	marks: Readonly<Record<string, number>>;
	/** 0: onset said; 1: retried; 2: escalated — nothing more. */
	step: 0 | 1 | 2;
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
	 * escalation raised): `retry` once, at once, for a fresh handler; then
	 * `escalate` — DevHub raises a rule-based escalation; then nothing until
	 * the subject really changes (`observe`). Nothing while it is being
	 * worked on mechanically (`Breach.inFlight`: the outcome decides) or
	 * while an escalation is open on it (the person has it).
	 */
	ladder(event: OrchestratorEvent, retry = true): LadderStep | undefined {
		const one = this.#find(event);
		if (one === undefined) return undefined;
		const episode = this.#episodes.get(one.key);
		if (episode === undefined || episode.step === 2) return undefined;
		if (one.breach.inFlight !== undefined || one.escalated === true)
			return undefined;
		if (episode.step === 0 && retry) {
			episode.step = 1;
			return "retry";
		}
		episode.step = 2;
		return "escalate";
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
