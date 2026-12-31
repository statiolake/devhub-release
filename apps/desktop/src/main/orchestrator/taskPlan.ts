import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { TaskEndings } from "./taskEndings.js";
import type { BesideTask } from "../../model/priority.js";
import { moved } from "../../model/moved.js";
import { withScope, type Task } from "../../model/tasks.js";
import { severalNamed } from "../../model/severalNamed.js";
import type { OrchestratorMode } from "../../model/orchestratorModes.js";
import {
	type SessionContext,
	ephemeralRefusal,
	ROUTER_KEY,
} from "./sessionContext.js";
import {
	type AgentId,
	type GateId,
	mintId,
	type TaskId,
} from "../../model/ids.js";
import {
	parseMarkedTaskNumber,
	taskMark,
	type TaskNumber,
} from "../../model/orchestrationNumbers.js";
import {
	shortId,
	named,
	nameAndShortId,
	nameOrId,
} from "../../model/idNames.js";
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

/** `resumeTarget` did not find it. */
export function noTaskAgent(agentId: AgentId): Refusal {
	return new Refusal(
		`${agentId} はどのタスクのエージェントでもありません`,
		"このエージェントはどのタスクのエージェントでもありません。",
	);
}

export interface ResumeTarget {
	readonly task: Task;
	readonly agent: TaskAgent;
	readonly live?: AgentId;
	readonly pick?: TaskAgentPick;
}

export interface TaskPlanPorts
	extends Pick<OrchestratorLoop, "now" | "observe" | "leader"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		"log" | "after" | "agent" | "agents"
	>;
	readonly store: Pick<
		TaskStore,
		| "taskMark"
		| "bind"
		| "createTask"
		| "edges"
		| "gates"
		| "nextNumbers"
		| "taskCalled"
		| "pickAgent"
		| "plan"
		| "planOrder"
		| "requireTask"
		| "setAssignment"
		| "setPinned"
		| "sessionLeftBy"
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
	readonly endings: () => Pick<TaskEndings, "taking">;
}

/**
 * The tasks as the plan has them: made, bound to their agents, ordered, pinned.
 * What a task is stays the store's (`taskStore.ts`), and what asks nothing more
 * is asked of the store; here is what one of these acts asks of the rest, and
 * what it sets going.
 */
export class TaskPlan {
	constructor(private readonly ports: TaskPlanPorts) {
		ports.store.setAssignment(this.#ownership);
	}

	plan(): Plan {
		return this.ports.store.plan();
	}

	/** As GitHub was last read. */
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

	/** Looked at again at once: what was held for it goes now. */
	setPinned(id: TaskId, pinned: boolean): void {
		this.ports.store.setPinned(id, pinned);
		this.ports.host.log(
			`[run.pin] ${this.ports.store.taskMark(id)}: ${pinned ? "pinned" : "unpinned"}`,
		);
		this.ports.observe();
	}

	anyPinned(): boolean {
		return this.ports.store.tasks().some((one) => one.pinned === true);
	}

	pinned(id: TaskId): boolean {
		return this.ports.store.task(id)?.pinned === true;
	}

	/**
	 * Whether the leader is asked in `mode` to check gate `id`, one DevHub cannot.
	 * Off, only one right before a pinned task: nothing else is driven, the check
	 * would be wasted.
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

	moveTaskFromGraph(taskId: TaskId, place: BesideTask): void {
		const order = this.ports.store.planOrder;
		const from = order.indexOf(taskId);
		const to = order.indexOf(place.taskId);
		const before = place.kind === "before";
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
				? [taskId, other]
				: [other, taskId];
			const key = [taskId, other].sort().join(":");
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
		const { store } = this.ports;
		// One closed since is in no order now.
		const pairs = [...this.#priorityChanges.values()].flatMap(([high, low]) => {
			const higher = store.task(high);
			const lower = store.task(low);
			return higher === undefined || lower === undefined
				? []
				: [[higher.number, lower.number] as const];
		});
		this.#priorityChanges.clear();
		this.ports.events.dispatch({ type: "person.changed_priority", pairs });
	}

	/** `order`: every open task, the highest first. */
	setPriorityOrder(order: readonly TaskId[]): void {
		this.ports.store.setPriorityOrder(order);
		this.ports.observe();
	}

	/**
	 * Why a task, as `task new` would make it (or `task edit --scope` would leave
	 * it), cannot be in the plan: a scope two tasks that may run at once both
	 * change. A task with no deadline is not refused.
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
		const id = request.id ?? mintId<TaskId>();
		const scope = request.scope?.map(normalizeScope);
		const tasks: readonly PlanTask[] =
			request.id === undefined
				? [
						...store.tasks(),
						{
							id,
							number: store.nextNumbers.task as TaskNumber,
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
			.find((one) => one.taskIds.includes(id));
		if (conflict !== undefined) {
			const other = store.requireTask(
				conflict.taskIds.find((one) => one !== id)!,
			).number;
			return `スコープ (${conflict.scopes.join(", ")}) が ${taskMark(other)} と重なり、2 つに順序がありません。同じパスで同時に動きかねないので、そのタスクの後か前に置くか (--after ${String(other)} / --before ${String(other)})、スコープを変えてください`;
		}
		return undefined;
	}

	/**
	 * A task as `task new` asks for it, `context` who asks. A leader turn's is its
	 * own until its pass ends (`newTask`).
	 */
	askedTask(
		request: NewPlannedTask,
		context: SessionContext | undefined,
	): Task {
		const inside =
			context?.taskId === undefined
				? undefined
				: this.ports.store.task(context.taskId);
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
	 * `madeIn`: the leader turn making it (`LeaderTurns.#madeIn`), recorded in the
	 * same transaction, so nothing reads the task without its owner.
	 */
	newTask(request: NewPlannedTask, madeIn?: string): Task {
		const store = this.ports.store;
		return store.transaction(() => {
			const made = store.createTask(request, this.ports.now());
			if (madeIn !== undefined) this.ports.leaderTurns.madeBy(made.id, madeIn);
			return made;
		});
	}

	/** Refused for one the pull-request sync would attach again. */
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

	/** It leaves the open task it was on. Refused while the task's own is open. */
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
					`${nameAndShortId(agent.name, agentId)} を ${this.ports.store.taskMark(id)} に付けていません`,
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
	 * `agentId` goes on with the conversation of task `id`'s agent `was` (`agent
	 * resume`, a switch of model or profile).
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

	#agentNow(text: string): AgentId | undefined {
		return agentNow(this.ports.store.tasks(), text);
	}

	/**
	 * The id of now of the agent `text` names by one it had before a resume: a
	 * task's, or a closed task's that somebody went on with. Asked where `text`
	 * names no open agent.
	 */
	agentNow(text: string): AgentId | undefined {
		const now = this.#agentNow(text);
		if (now !== undefined) return now;
		const sessionId = this.ports.store.sessionLeftBy(text);
		return sessionId === undefined
			? undefined
			: this.ports.host.agents().find((one) => one.session === sessionId)?.id;
	}

	/** Of the newest task first. */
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

	#liveIds(): ReadonlySet<AgentId> {
		return new Set(this.ports.host.agents().map((one) => one.id));
	}

	/**
	 * What `agent resume <task|agent>` brings back: `text` a task (`%12`, `#12`,
	 * `12`), or a bound agent (`named`; else by an id it had before a resume),
	 * newest task first. Undefined: neither (it may be a session id).
	 */
	resumeTarget(text: string): ResumeTarget | undefined {
		const liveIds = this.#liveIds();
		const answer = (task: Task, agent: TaskAgent) => ({
			task,
			agent,
			...(liveIds.has(agent.agentId) ? { live: agent.agentId } : {}),
		});
		const typed = parseMarkedTaskNumber(text);
		if (typed !== undefined) {
			const task = this.ports.store.taskCalled(typed);
			const pick = this.ports.store.pickAgent(task.id);
			if (pick === undefined) throw new Refusal(noMemberText(task));
			return { ...answer(task, pick.agent), pick };
		}
		const id = text.trim();
		const byNow = this.#agentsNamed(id);
		const matches =
			byNow.length > 0 ? byNow : this.#agentsNamed(this.#agentNow(id) ?? id);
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
	 * The task's member (`memberAgentOf`); `liveOnly`: only if open now (to send
	 * to or read).
	 */
	pickAgent(taskId: TaskId, liveOnly = false): TaskAgentPick | undefined {
		const live = this.#liveIds();
		return this.ports.store.pickAgent(
			taskId,
			liveOnly ? (agent) => live.has(agent.agentId) : undefined,
		);
	}
}
