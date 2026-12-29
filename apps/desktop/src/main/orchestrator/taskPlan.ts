import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { TaskEndings } from "./taskEndings.js";
import { besideWhom, type BesideTask } from "../../model/priority.js";
import { moved } from "../../model/moved.js";
import { withScope } from "../../model/tasks.js";
import { severalNamed } from "../../model/severalNamed.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import type { SessionContext } from "./sessionContext.js";
import { ephemeralRefusal, ROUTER_KEY } from "./sessionContext.js";
import {
	taskMark,
	parseMarkedTaskId,
	type GateId,
	type TaskId,
} from "../../model/orchestrationIds.js";
import {
	shortId,
	named,
	nameAndShortId,
	nameOrId,
} from "../../model/idNames.js";
import { type AgentId } from "../../model/ids.js";
import {
	type GitHubItem,
	type GitHubItemId,
	itemId,
	linkName,
} from "../../model/github.js";
import { terminalAgentRefusal, turnReadable } from "../../model/turns.js";
import type { PlanReview } from "./planReview.js";
import {
	agentNow,
	memberInTheWay,
	type TaskAgent,
	type TaskAgentPick,
	noMemberText,
} from "../../model/taskAgents.js";
import type { Task } from "../../model/tasks.js";
import { pullKeysOf, controllingIssue } from "../../model/cardTree.js";
import {
	Plan,
	normalizeScope,
	type PlanTask,
	gateRef,
	isTaskRef,
	taskRef,
	type Ownership,
	CardStateRefusal,
	PlanError,
} from "../../model/plan.js";
import type { NewPlannedTask, TaskStore } from "./taskStore.js";
import { Refusal } from "../../model/refusal.js";
import { type TaskCards, unreadRoots } from "./taskCards.js";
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
	/** `%T`'s member (`memberAgentOf`), and the others. */
	readonly pick?: TaskAgentPick;
}

export interface TaskPlanPorts
	extends Pick<OrchestratorLoop, "now" | "observe" | "leader"> {
	/** What the service was handed. */
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "after" | "agent" | "agents"
	>;
	readonly store: Pick<
		TaskStore,
		| "bind"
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
	readonly cards: TaskCards;
	readonly leaderTurns: LeaderTurns;
	readonly events: EventDispatcher;
	readonly reviews: () => PlanReview;
	/** Which tasks an agent may still come to. */
	readonly endings: () => Pick<TaskEndings, "taking">;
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
				unread: unreadRoots(cards),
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
		return this.ports.store.tasks().some((one) => one.pinned === true);
	}

	/** Whether task `id` is open and pinned (`Task.pinned`). */
	pinned(id: TaskId): boolean {
		return this.ports.store.task(id)?.pinned === true;
	}

	/**
	 * Whether the leader is asked in `mode` to check gate `id`, one DevHub
	 * cannot. Off, only one right before a pinned task (`pinned`): nothing
	 * else is driven, the check would be wasted.
	 */
	gateAsked(plan: Plan, id: GateId, mode: OrchestratorMode): boolean {
		return (
			mode !== "off" ||
			plan
				.succs(gateRef(id))
				.some((ref) => isTaskRef(ref) && this.pinned(ref.id))
		);
	}

	/** The net pairs crossed by the person's recent graph moves. */
	readonly #priorityChanges = new Map<string, readonly [TaskId, TaskId]>();

	#priorityChangeTimer: (() => void) | undefined;

	moveTaskFromGraph(task: TaskId, place: BesideTask): void {
		const order = this.ports.store.planOrder;
		const from = order.indexOf(task);
		const to = order.indexOf(besideWhom(place));
		const before = "before" in place;
		if (from < 0 || to < 0)
			throw new PlanError("タスクか、置く先のタスクがもう開いていません。");
		if (from === to || before === from < to) return;
		const crossed = before
			? order.slice(to, from)
			: order.slice(from + 1, to + 1);
		this.setPriorityOrder(moved(order, from, to));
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
		this.#priorityChangeTimer?.();
		this.#priorityChangeTimer = this.ports.host.after(600, () =>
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
	placementProblem(
		request: Partial<
			Pick<NewPlannedTask, "title" | "scope" | "after" | "before">
		> & {
			readonly id?: TaskId;
		},
	): string | undefined {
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
						return withScope(one, scope);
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
	unlinkPull(id: TaskId, pull: GitHubItem): Task {
		const task = this.ports.store.requireTask(id);
		const issue = controllingIssue(task);
		const key = itemId(pull);
		if (issue !== undefined) {
			const relates = (one: GitHubItemId, other: GitHubItemId) =>
				(this.ports.cards.cardFacts().get(one)?.related ?? []).some(
					(each) => itemId(each) === other,
				);
			if (
				pullKeysOf(task).includes(key) &&
				(relates(issue, key) || relates(key, issue))
			)
				throw new CardStateRefusal(
					`GitHub は ${linkName(key)} を ${linkName(issue)} に関連付けています (一方が他方を閉じるか、Issue の Development にリンクされています)。DevHub はそういう pull request を自分で付けるので、いま外しても次に読むときに戻ります。先に GitHub でその関連を外し (pull request の本文の closing reference か、Development のリンク)、それから task unlink してください。何も変えていません。`,
				);
		}
		return this.ports.store.unlinkPull(id, pull, this.ports.now());
	}

	/**
	 * Bind an agent (by full id) to a task as its member (`bindAgent`): it
	 * leaves the open task it was on. Refused while the task's own is open.
	 */
	bindTask(id: TaskId, agentId: AgentId): Task {
		// The leader (the router and its forks) works for every task and is
		// no task's agent: bound, it would be asked to report as a member.
		if (this.ports.leaderTurns.leads(agentId))
			throw new Refusal(
				`エージェント ${shortId(agentId)} はリーダー (リーダーかその fork) で、タスクのエージェントにはなりません。`,
			);
		const live = this.ports.host.agents();
		const agent = live.find((one) => one.id === agentId);
		if (agent !== undefined && !turnReadable(agent))
			throw new Refusal(
				terminalAgentRefusal(
					`${nameAndShortId(agent.name, agentId)} を ${taskMark(id)} に付けていません`,
				),
			);
		const inTheWay = memberInTheWay(
			this.ports.endings().taking(id),
			(one) => live.some((each) => each.id === one),
			agentId,
		);
		if (inTheWay !== undefined) throw new Refusal(`${inTheWay}。`);
		return this.ports.store.bind(
			id,
			{ agentId, name: nameOrId(agent?.name, agentId) },
			this.ports.now(),
		);
	}

	/**
	 * The agent `agentId` going on with the conversation of task `id`'s
	 * agent `was` (`agent resume`, a switch of model or profile): it takes
	 * the entry's place, its role kept (`TaskStore.succeed`) — never an
	 * entry beside the old one.
	 */
	succeedTaskAgent(id: TaskId, was: AgentId, agentId: AgentId): Task {
		const live = this.#liveIds();
		const inTheWay = memberInTheWay(
			this.ports.endings().taking(id),
			(one) => one !== was && live.has(one),
			agentId,
		);
		if (inTheWay !== undefined) throw new Refusal(`${inTheWay}。`);
		const name = nameOrId(this.ports.host.agent(agentId)?.name, agentId);
		return this.ports.store.succeed(
			id,
			was,
			{ agentId, name },
			this.ports.now(),
		);
	}

	/** The id of now of a task's agent that `text` names by one it had before a resume (`agentNow`). */
	agentNow(text: string): AgentId | undefined {
		return agentNow(this.ports.store.tasks(), text);
	}

	/** The tasks' agents that `text` names (`named`), of the newest task first. */
	#agentsNamed(
		text: string,
	): readonly { readonly task: Task; readonly agent: TaskAgent }[] {
		return named(
			[...this.ports.store.tasks()]
				.reverse()
				.flatMap((task) => task.agents.map((agent) => ({ task, agent }))),
			text,
			(one) => one.agent.agentId,
			(one) => one.agent.name === text,
		);
	}

	/** The Agents open now. */
	#liveIds(): ReadonlySet<AgentId> {
		return new Set(this.ports.host.agents().map((one) => one.id));
	}

	/**
	 * The agent `agent resume <task|agent>` brings back: the latest of the
	 * task's bound agents (`text` a task: `%12`, `#12`, `12`), or the
	 * bound agent `text` names (`named`; else by an id it had before a resume,
	 * `agentNow`), newest task first. Undefined: `text` names neither (it may be a session id).
	 * `live` is the agent running that conversation now, when one is.
	 */
	resumeTarget(text: string): ResumeTarget | undefined {
		const liveIds = this.#liveIds();
		const answer = (task: Task, agent: TaskAgent) => ({
			task,
			agent,
			...(liveIds.has(agent.agentId) ? { live: agent.agentId } : {}),
		});
		const typed = parseMarkedTaskId(text);
		if (typed !== undefined) {
			const task = this.ports.store.requireTask(typed);
			const pick = this.ports.store.pickAgent(task.id);
			if (pick === undefined) throw new Refusal(noMemberText(task));
			return { ...answer(task, pick.agent), pick };
		}
		const id = text.trim();
		const byNow = this.#agentsNamed(id);
		const matches =
			byNow.length > 0 ? byNow : this.#agentsNamed(this.agentNow(id) ?? id);
		if (matches.length === 0) return undefined;
		if (new Set(matches.map((one) => one.agent.agentId)).size > 1)
			throw new Refusal(
				severalNamed(
					JSON.stringify(id),
					"タスクのエージェントの複数",
					[
						...new Set(
							matches.map((one) => `${one.agent.agentId} (${one.agent.name})`),
						),
					].join(", "),
				),
			);
		return answer(matches[0]!.task, matches[0]!.agent);
	}

	/**
	 * The agent task `taskId` names (its member, `memberAgentOf`); `liveOnly`: among
	 * those open now (to send to or read). Undefined: none.
	 */
	pickAgent(taskId: TaskId, liveOnly = false): TaskAgentPick | undefined {
		const live = this.#liveIds();
		return this.ports.store.pickAgent(
			taskId,
			liveOnly ? (agent) => live.has(agent.agentId) : undefined,
		);
	}
}
