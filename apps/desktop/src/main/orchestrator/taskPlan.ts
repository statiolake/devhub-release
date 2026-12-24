import type { SessionContext } from "./sessionContext.js";
import { ephemeralRefusal, ROUTER_KEY } from "./sessionContext.js";
import {
	taskMark,
	parseMarkedTaskId,
	type GateId,
	type TaskId,
} from "../../model/orchestrationIds.js";
import { shortId, named } from "../../model/idNames.js";
import { type AgentId } from "../../model/ids.js";
import { gitHubUrlKey, isPullKey, linkName } from "../../model/github.js";
import { terminalAgentRefusal, turnReadable } from "../../model/turns.js";
import type { PlanReview } from "./planReview.js";
import type {
	TaskRole,
	TaskAgent,
	TaskAgentPick,
} from "../../model/taskAgents.js";
import type { Task } from "../../model/tasks.js";
import { pullKeysOf } from "../../model/cardTree.js";
import {
	Plan,
	normalizeScope,
	type PlanTask,
	gateRef,
	isTaskRef,
	refId,
	taskRef,
	type NodeRef,
	type Ownership,
	CardStateRefusal,
	PlanError,
} from "../../model/plan.js";
import type { NewPlannedTask, TaskStore } from "./taskStore.js";
import { Refusal } from "../../model/refusal.js";
import { laneItem, controllingIssue, type TaskCards } from "./taskCards.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { LeaderTurns } from "./leaderTurns.js";
import type { EventDispatcher } from "./eventDispatcher.js";

/** What `resumeTarget` did not find, asked for as a task's agent by its id. */
export function noTaskAgent(agentId: AgentId): Refusal {
	return new Refusal(
		`${agentId} はどのタスクのエージェントでもありません`,
		"このエージェントはどのタスクのエージェントでもありません。",
	);
}

/** A task's agent to go on with (`TaskPlan.resumeTarget`). */
export interface ResumeTarget {
	readonly task: Task;
	readonly agent: TaskAgent;
	/** The agent running that conversation now. */
	readonly live?: AgentId;
	/** `%T`'s primary (`primaryOf`), and the others. */
	readonly pick?: TaskAgentPick;
}

export interface TaskPlanPorts {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "setTimer" | "agent" | "agents"
	>;
	readonly store: Pick<
		TaskStore,
		| "bind"
		| "choosePrimary"
		| "createTask"
		| "edges"
		| "gates"
		| "nextTaskId"
		| "pickAgent"
		| "plan"
		| "planOrder"
		| "requireTask"
		| "setAssignment"
		| "setPinned"
		| "setPriorityOrder"
		| "succeed"
		| "task"
		| "tasks"
		| "transaction"
		| "unlinkPull"
	>;
	readonly now: () => number;
	readonly cards: TaskCards;
	readonly leaderTurns: LeaderTurns;
	/** Read everything again. */
	readonly observe: () => void;
	/** The orchestrator, while it is there. */
	readonly leader: () => string | undefined;
	readonly events: EventDispatcher;
	readonly reviews: () => PlanReview;
}

/**
 * The tasks as the plan has them (`docs/orchestrator.md`): made, bound to
 * their agents, ordered, pinned. What a task is stays the store's
 * (`taskStore.ts`), and what asks nothing more is asked of the store; here is
 * what one of these acts asks of the rest, and what it sets going.
 */
export class TaskPlan {
	constructor(private readonly ports: TaskPlanPorts) {
		ports.store.setAssignment(this.#ownership);
	}

	/** The plan as the file holds it now (`model/plan.ts`). */
	plan(): Plan {
		return this.ports.store.plan();
	}

	/**
	 * What the gate rule reads (`Plan.gateRefusal`): each task's cards, as
	 * GitHub was last read (`TaskCards.cardsOf`).
	 */
	readonly #ownership: Ownership = {
		cards: (id) => {
			const task = this.ports.store.task(id);
			if (task === undefined) return undefined;
			const cards = this.ports.cards.cardsOf(task);
			return {
				cardKeys: cards.tree.cards,
				unread: cards.tree.roots.filter(
					(key) => cards.classes.get(key) === undefined,
				),
				state: cards.state,
			};
		},
	};

	/**
	 * The person pinned task `id`, or took the pin off (`Task.pinned`): its
	 * deliveries and its start go as in full whatever the mode, past every
	 * cap, and count toward them. Looked at again at once: what was held
	 * for it goes now.
	 */
	setPinned(id: TaskId, pinned: boolean): void {
		this.ports.store.setPinned(id, pinned);
		this.ports.host.log(
			`[run.pin] ${taskMark(id)}: ${pinned ? "pinned" : "unpinned"}`,
		);
		this.ports.observe();
	}

	/** Whether any open task is pinned. */
	anyPinned(): boolean {
		return this.ports.store
			.tasks()
			.some((one) => one.done === undefined && one.pinned === true);
	}

	/** Whether task `id` is open and pinned (`Task.pinned`). */
	pinned(id: TaskId): boolean {
		return this.ports.store.task(id)?.pinned === true;
	}

	/** Whether gate `id` is right before a pinned task (`pinned`). */
	beforePinned(plan: Plan, id: GateId): boolean {
		return plan
			.succs(gateRef(id))
			.some((ref) => isTaskRef(ref) && this.pinned(refId(ref)));
	}

	/** The net pairs crossed by the person's recent graph moves. */
	readonly #priorityChanges = new Map<string, readonly [TaskId, TaskId]>();

	#priorityChangeTimer: { cancel(): void } | undefined;

	moveTaskFromGraph(task: TaskId, anchor: TaskId, before: boolean): void {
		const order = [...this.ports.store.planOrder];
		const from = order.indexOf(task);
		const to = order.indexOf(anchor);
		if (from < 0 || to < 0)
			throw new PlanError("タスクか、置く先のタスクがもう開いていません。");
		if (from === to || before === from < to) return;
		const crossed = before
			? order.slice(to, from)
			: order.slice(from + 1, to + 1);
		order.splice(from, 1);
		order.splice(to, 0, task);
		this.setPriorityOrder(order);
		this.ports.reviews().personActed();

		for (const other of crossed) {
			const pair: readonly [TaskId, TaskId] = before
				? [task, other]
				: [other, task];
			const key = `${String(Math.min(task, other))}:${String(Math.max(task, other))}`;
			const previous = this.#priorityChanges.get(key);
			if (previous !== undefined && previous[0] !== pair[0])
				this.#priorityChanges.delete(key);
			else this.#priorityChanges.set(key, pair);
		}
		this.#priorityChangeTimer?.cancel();
		this.#priorityChangeTimer = this.ports.host.setTimer(600, () =>
			this.#tellPriorityChanges(),
		);
	}

	#tellPriorityChanges(): void {
		this.#priorityChangeTimer = undefined;
		if (this.#priorityChanges.size === 0) return;
		const pairs = [...this.#priorityChanges.values()];
		this.#priorityChanges.clear();
		this.ports.events.dispatch({ type: "person.changed_priority", pairs });
	}

	/** Every open task's priority set, in descending order. */
	setPriorityOrder(order: readonly TaskId[]): void {
		this.ports.store.setPriorityOrder(order);
		this.ports.observe();
	}

	/**
	 * Why a task, as `task new` would make it (or `task edit --scope` would
	 * leave it), cannot be in the plan, if it cannot: a scope two tasks that
	 * may run at once both change (an unordered overlap). The command line
	 * refuses it with this. A deadline is optional: a task with none, own
	 * or derived, is not refused.
	 */
	placementProblem(request: {
		readonly id?: TaskId;
		readonly title?: string;
		readonly scope?: readonly string[];
		readonly after?: readonly NodeRef[];
		readonly before?: readonly NodeRef[];
	}): string | undefined {
		const store = this.ports.store;
		const now = this.ports.now();
		const id = request.id ?? store.nextTaskId;
		const scope = request.scope?.map(normalizeScope);
		const tasks: readonly PlanTask[] =
			request.id === undefined
				? [
						...store.tasks(),
						{
							id,
							title: request.title ?? "",
							createdAt: now,
							...(scope === undefined || scope.length === 0 ? {} : { scope }),
						},
					]
				: store.tasks().map((one): PlanTask => {
						if (one.id !== id || scope === undefined) return one;
						const { scope: _old, ...rest } = one;
						return scope.length === 0 ? rest : { ...rest, scope };
					});
		const self = taskRef(id);
		const plan = new Plan({
			tasks,
			gates: store.gates(),
			edges: [
				...store.edges(),
				...(request.after ?? []).map((from) => ({ from, to: self })),
				...(request.before ?? []).map((to) => ({ from: self, to })),
			],
		});
		const conflict = plan
			.scopeConflicts()
			.find((one) => one.a === id || one.b === id);
		if (conflict !== undefined) {
			const other = conflict.a === id ? conflict.b : conflict.a;
			return `スコープ (${conflict.scopes.join(", ")}) が ${taskMark(other)} と重なり、2 つに順序がありません。同じパスで同時に動きかねないので、そのタスクの後か前に置くか (--after ${String(other)} / --before ${String(other)})、スコープを変えてください`;
		}
		return undefined;
	}

	/**
	 * A task as `task new` asks for it, `context` who asks: an ephemeral one
	 * only where a timer is handled (`ephemeralRefusal`), and none that may
	 * not stand where it is put (`placementProblem`). A leader turn's is its
	 * own until its pass ends (`newTask`).
	 */
	askedTask(
		request: NewPlannedTask,
		context: SessionContext | undefined,
	): Task {
		const inside =
			context?.task === undefined
				? undefined
				: this.ports.store.task(context.task);
		const refused =
			request.ephemeral === true
				? ephemeralRefusal(context, inside)
				: undefined;
		if (refused !== undefined) throw new Refusal(refused);
		const problem = this.placementProblem(request);
		if (problem !== undefined)
			throw new Refusal(
				`task new を断りました: ${problem}。何も作っていません。`,
			);
		return this.newTask(
			request,
			context?.role === "router"
				? ROUTER_KEY
				: context?.role === "handler"
					? context.delivery
					: undefined,
		);
	}

	/**
	 * A task made. `madeIn`: the leader turn making it (its delivery key, or
	 * `router`), whose it is until its pass ends (`LeaderTurns.#madeIn`) — recorded in
	 * the same transaction, so nothing reads the task without its owner.
	 */
	newTask(request: NewPlannedTask, madeIn?: string): Task {
		const store = this.ports.store;
		return store.transaction(() => {
			const made = store.createTask(request, this.ports.now());
			if (madeIn !== undefined) this.ports.leaderTurns.madeBy(made.id, madeIn);
			return made;
		});
	}

	/**
	 * `task unlink T <pr>`: taken off T's record. One GitHub relates to
	 * T's Issue is refused: the pull-request sync would attach it again at
	 * the next reading, so that relation is what to remove.
	 */
	unlinkPull(id: TaskId, pull: string): Task {
		const task = this.ports.store.requireTask(id);
		const issue = controllingIssue(task);
		const key = gitHubUrlKey(pull);
		if (issue !== undefined && key !== undefined && isPullKey(key)) {
			const facts = (one: string) =>
				laneItem(this.ports.cards.cardFacts(), one);
			if (
				pullKeysOf(task).includes(key) &&
				(facts(issue)?.related?.includes(key) === true ||
					facts(key)?.related?.includes(issue) === true)
			)
				throw new CardStateRefusal(
					`GitHub は ${linkName(key)} を ${linkName(issue)} に関連付けています (一方が他方を閉じるか、Issue の Development にリンクされています)。DevHub はそういう pull request を自分で付けるので、いま外しても次に読むときに戻ります。先に GitHub でその関連を外し (pull request の本文の closing reference か、Development のリンク)、それから task unlink してください。何も変えていません。`,
				);
		}
		return this.ports.store.unlinkPull(id, pull, this.ports.now());
	}

	/**
	 * Bind agents (by full id) to a task as `role` (`bindAgent`): each
	 * leaves the open task it was on.
	 */
	bindTask(id: TaskId, agentIds: readonly AgentId[], role: TaskRole): Task {
		// The leader (the router and its forks) works for every task and is
		// no task's agent: bound, it would be asked to report as a member.
		for (const agentId of agentIds)
			if (
				agentId === this.ports.leader() ||
				this.ports.leaderTurns.isFork(agentId)
			)
				throw new Refusal(
					`エージェント ${shortId(agentId)} はリーダー (リーダーかその fork) で、タスクのエージェントにはなりません。`,
				);
		const live = this.ports.host.agents();
		for (const agentId of agentIds) {
			const agent = live.find((one) => one.id === agentId);
			if (agent !== undefined && !turnReadable(agent))
				throw new Refusal(
					terminalAgentRefusal(
						`${agent.name} (${shortId(agentId)}) を ${taskMark(id)} に付けていません`,
					),
				);
		}
		const names = new Map<AgentId, string>(
			live.map((one) => [one.id, one.name]),
		);
		const bound = this.ports.store.bind(
			id,
			agentIds.map((agentId) => ({
				agentId,
				name: names.get(agentId) ?? shortId(agentId),
			})),
			this.ports.now(),
			role,
		);
		return bound;
	}

	/**
	 * The agent `agentId` going on with the conversation of task `id`'s
	 * agent `was` (`agent resume`, a switch of model or profile): it takes
	 * the entry's place, its role kept (`TaskStore.succeed`) — never an
	 * entry beside the old one.
	 */
	succeedTaskAgent(id: TaskId, was: string, agentId: AgentId): Task {
		const name = this.ports.host.agent(agentId)?.name ?? shortId(agentId);
		const bound = this.ports.store.succeed(
			id,
			was,
			{ agentId, name },
			this.ports.now(),
		);
		return bound;
	}

	/** `task primary T <agent>`: one of its agents made its primary. */
	choosePrimary(id: TaskId, agentId: AgentId): Task {
		const task = this.ports.store.choosePrimary(id, agentId, this.ports.now());
		this.ports.observe();
		return task;
	}

	/**
	 * The agent `agent resume <task|agent>` brings back: the latest of the
	 * task's bound agents (`text` a task: `%12`, `#12`, `12`), or the
	 * bound agent `text` names (`named`), newest
	 * task first. Undefined: `text` names neither (it may be a session id).
	 * `live` is the agent running that conversation now, when one is.
	 */
	resumeTarget(text: string): ResumeTarget | undefined {
		const liveIds = new Set<AgentId>(
			this.ports.host.agents().map((one) => one.id),
		);
		const answer = (task: Task, agent: TaskAgent) => ({
			task,
			agent,
			...(liveIds.has(agent.agentId) ? { live: agent.agentId } : {}),
		});
		const typed = parseMarkedTaskId(text);
		if (typed !== undefined) {
			const task = this.ports.store.requireTask(typed);
			const pick = this.ports.store.pickAgent(task.id);
			if (pick === undefined)
				throw new Refusal(
					task.agents.length === 0
						? `${taskMark(task.id)} にはエージェントがいません。主担当を始めてください (agent new --task ${String(task.id)} --primary … / issue assign … --task ${String(task.id)} --primary)。`
						: `${taskMark(task.id)} には主担当がいません。エージェントから選ぶか (task primary ${String(task.id)} <agent>: ${task.agents.map((one) => `${shortId(one.agentId)} ${one.name}`).join(", ")})、id で再開してください (agent resume <agent>)。`,
				);
			return { ...answer(task, pick.agent), pick };
		}
		const id = text.trim();
		const matches = named(
			[...this.ports.store.tasks()]
				.reverse()
				.flatMap((task) => task.agents.map((agent) => ({ task, agent }))),
			id,
			(one) => one.agent.agentId,
			(one) => one.agent.name === id,
		);
		if (matches.length === 0) return undefined;
		if (new Set(matches.map((one) => one.agent.agentId)).size > 1)
			throw new Refusal(
				`${JSON.stringify(id)} はタスクのエージェントの複数に当たります: ${[...new Set(matches.map((one) => `${one.agent.agentId} (${one.agent.name})`))].join(", ")}。id で指定してください。`,
			);
		return answer(matches[0]!.task, matches[0]!.agent);
	}

	/**
	 * The agent task `taskId` names (its primary, `primaryOf`); `liveOnly`: among
	 * those open now (to send to or read). Undefined: none.
	 */
	pickAgent(taskId: TaskId, liveOnly = false): TaskAgentPick | undefined {
		const live = new Set<AgentId>(
			this.ports.host.agents().map((one) => one.id),
		);
		return this.ports.store.pickAgent(
			taskId,
			liveOnly ? (agent) => live.has(agent.agentId) : undefined,
		);
	}
}
