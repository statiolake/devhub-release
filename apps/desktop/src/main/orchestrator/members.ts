import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { sameJson } from "../../model/jsonValue.js";
import { limitAhead } from "../../model/row.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import type { Ledger } from "./ledger.js";
import type { AgentStatus } from "../../model/agentStatus.js";
import type { Agent } from "../../model/agent.js";
import {
	agentRuns,
	workOf,
	agentWaitsOnPerson,
	agentToRun,
} from "../../model/memberState.js";
import type { MemberStops } from "./memberStops.js";
import { turnReadable } from "../../model/turns.js";
import type { Task } from "../../model/tasks.js";
import {
	holderOf,
	agentsTaken,
	agentsByTask,
	agentsOfTask,
	type AgentOfTask,
	type TaskHolder,
} from "../../model/taskPresence.js";
import type { ResumeObstacle } from "../../model/resumeObstacle.js";
import { MemberRuns } from "./runBackground.js";
import type { TaskStore } from "./taskStore.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

export interface MembersPorts
	extends Pick<OrchestratorLoop, "now" | "observe" | "leader"> {
	readonly host: Pick<
		OrchestratorServicePorts,
		"agent" | "agents" | "sessionsRead" | "workspaceAt"
	>;
	readonly store: Pick<TaskStore, "task" | "taskOfAgent" | "tasks">;
	readonly runs: MemberRuns;
	readonly stops: () => MemberStops;
	readonly ledger: () => Ledger;
}

/**
 * Which agent is a task's, which task is an agent's, and what a task's
 * member does now: working, waiting, or stopped. Read off the roster each
 * time it is asked. Kept here is only what the roster does not say: the
 * starts in flight, what is in the way of resuming a stopped agent, and
 * each agent's status as last seen.
 */
export class Members {
	constructor(private readonly ports: MembersPorts) {}

	/** Each agent's status at the last projection: what moved to working. */
	readonly #status = new Map<AgentId, AgentStatus>();

	/** Each of `agents` an open task of the person's work takes, with that task: not a tracking task's. */
	ofWork(
		agents: readonly Agent[],
	): readonly { readonly task: Task; readonly agent: Agent }[] {
		const tasks = this.ports.store.tasks();
		const taken = agentsByTask(tasks, agents);
		return tasks.flatMap((task) =>
			task.tracking === true
				? []
				: (taken.get(task.id) ?? []).map((agent) => ({ task, agent })),
		);
	}

	memberRunning(task: Task, agents: readonly Agent[]): boolean {
		return agentsTaken(task, this.ports.store.tasks(), agents).some(agentRuns);
	}

	/**
	 * Whether task `task`'s member runs or is about to. An agent silent on
	 * DevHub's words (`silentSince`) is stuck, not about to run. No draft is shown
	 * on the task then: shown, the run would withdraw it at once.
	 */
	memberBusy(task: Task, agents: readonly Agent[]): boolean {
		return (
			this.memberRunning(task, agents) ||
			this.ports.runs.coming(task.id) ||
			agentsTaken(task, this.ports.store.tasks(), agents).some(agentToRun)
		);
	}

	/**
	 * What is in the way of resuming each stopped agent, by its id, as main
	 * reads it from their records (`EndedTaskAgents.refresh`), for the board.
	 */
	#resumeObstacles: ReadonlyMap<AgentId, ResumeObstacle> = new Map();

	get resumeObstacles(): ReadonlyMap<AgentId, ResumeObstacle> {
		return this.#resumeObstacles;
	}

	/** The obstacles were read again: on the board when they changed. */
	setResumeObstacles(obstacles: ReadonlyMap<AgentId, ResumeObstacle>): void {
		const same =
			obstacles.size === this.#resumeObstacles.size &&
			[...obstacles].every(([agentId, obstacle]) =>
				sameJson(this.#resumeObstacles.get(agentId), obstacle),
			);
		if (same) return;
		this.#resumeObstacles = new Map(obstacles);
		// The loop reads it too (`holderOf`): a pass, which publishes.
		this.ports.observe();
	}

	/**
	 * Starts in flight (`beginStart`): the agents there when each began, and
	 * the task it binds its agent to, if any.
	 */
	readonly #starts = new Set<{
		readonly taskId?: TaskId;
		readonly known: ReadonlySet<AgentId>;
	}>();

	/**
	 * A start of an agent for task `task` begins (`agent new --task`, `issue
	 * assign`, `agent resume %T`, a queued one DevHub carries out, the person's
	 * own): until the returned function is called, an agent that appeared since
	 * and is bound to no open task is read as the start's — on `task`, or, with
	 * none, not read at all — so the invariant never sees it untasked between its
	 * creation and its bind. The start binds it as soon as its id is known; the
	 * end reads the invariant again.
	 */
	beginStart(taskId: TaskId | undefined): () => void {
		const start = {
			...(taskId === undefined ? {} : { task: taskId }),
			known: new Set(this.ports.host.agents().map((one) => one.id)),
		};
		this.#starts.add(start);
		return () => {
			if (this.#starts.delete(start)) this.ports.observe();
		};
	}

	/** The agents a start in flight holds (`beginStart`): id → its task. */
	startingAgents(
		agents: readonly { readonly id: AgentId }[],
	): ReadonlyMap<AgentId, TaskId | undefined> {
		const out = new Map<AgentId, TaskId | undefined>();
		if (this.#starts.size === 0) return out;
		const bound = new Set(
			this.ports.store
				.tasks()
				.flatMap((one) => one.agents.map((agent) => agent.agentId)),
		);
		for (const agent of agents) {
			if (bound.has(agent.id)) continue;
			const start = [...this.#starts].find((one) => !one.known.has(agent.id));
			if (start !== undefined) out.set(agent.id, start.taskId);
		}
		return out;
	}

	/**
	 * The running agents' names, by id: who an event names now. Asked with who
	 * was written down too (`TroubleRevision.by`), which may be no agent.
	 */
	agentNames(): ReadonlyMap<AgentId, string> {
		return new Map(this.ports.host.agents().map((one) => [one.id, one.name]));
	}

	managed(agentId: AgentId): boolean {
		return this.ports.host.agent(agentId)?.managed === true;
	}

	/**
	 * The open task whose record takes `agentId` now (`TaskStore.taskOfAgent`),
	 * before a save's observe takes the record to it.
	 */
	taskOf(
		agentId: AgentId,
		roster: readonly Agent[] = this.ports.host.agents(),
	): Task | undefined {
		return this.ports.store.taskOfAgent(agentId, roster);
	}

	/**
	 * Whether task `id` waits on a usage limit's reset, not come or not known
	 * (docs/orchestrator.md, "Usage limits").
	 */
	waitsOnReset(id: TaskId): boolean {
		return (
			limitAhead(this.ports.ledger().limits(id), this.ports.now()) !== undefined
		);
	}

	/**
	 * Whether task `id` waits on something only someone else ends — its usage
	 * limit's reset (`waitsOnReset`), or a member stopped by a failure
	 * (`MemberStops.stoppedOf`) — and so holds no slot (`MemberRuns`).
	 */
	waitsOnPerson(
		id: TaskId,
		agents: readonly Agent[] = this.ports.host.agents(),
	): boolean {
		if (this.waitsOnReset(id)) return true;
		const task = this.ports.store.task(id);
		return (
			task !== undefined &&
			this.ports.stops().stoppedOf(task, agents) !== undefined
		);
	}

	/**
	 * The open tasks an agent of which is at work now — a turn, or words
	 * queued for it unless `queued` is false (`workOf`): what
	 * the limiter, the plan's running and a task drop read.
	 */
	busyTasks(
		agents: readonly Agent[] = this.ports.host.agents(),
		queued = true,
	): Set<TaskId> {
		const busy = new Set<TaskId>();
		const tasks = this.ports.store.tasks();
		const taken = agentsByTask(tasks, agents);
		for (const task of tasks) {
			const work = workOf((taken.get(task.id) ?? []).filter(turnReadable));
			if (work.has("turn") || (queued && work.has("queued"))) busy.add(task.id);
		}
		return busy;
	}

	/**
	 * Who holds task `task` now (`holderOf`, over the roster `agents`): the
	 * one reading for the loop's member, the terminal a task holds
	 * (`heldPastMode`, the refusals) and `agent send` (`taskHeldBy`).
	 */
	holderOf(task: Task, agents: readonly Agent[]): TaskHolder {
		return holderOf(task, {
			agents,
			leaderId: this.ports.leader(),
			sessionsRead: this.ports.host.sessionsRead(),
			obstacles: this.#resumeObstacles,
		});
	}

	/** The open terminal a record of `task` takes, if any (`holderOf`: `terminal`). */
	terminalOf(task: Task, agents: readonly Agent[]): Agent | undefined {
		const holder = this.holderOf(task, agents);
		return holder.kind === "terminal" ? holder.agent : undefined;
	}

	/**
	 * Which open task holds agent `agentId` now, and how (`holderOf`): as
	 * its member (`live` or `unfollowed`: the task's words for it are the
	 * task's instruction) or as a terminal bound to it (the loop sends it
	 * nothing; the person's `agent send` interrupts it). Undefined: none.
	 */
	taskHeldBy(
		agentId: AgentId,
	):
		| { readonly taskId: TaskId; readonly as: "member" | "terminal" }
		| undefined {
		const store = this.ports.store;
		const agents = this.ports.host.agents();
		for (const task of store.tasks()) {
			const holder = this.holderOf(task, agents);
			if (holder.kind === "terminal" && holder.agent.id === agentId)
				return { taskId: task.id, as: "terminal" };
			if (
				(holder.kind === "live" || holder.kind === "unfollowed") &&
				holder.agent.id === agentId
			)
				return { taskId: task.id, as: "member" };
		}
		return undefined;
	}

	resumeObstacle(agentId: AgentId): ResumeObstacle | undefined {
		return this.#resumeObstacles.get(agentId);
	}

	agentsOf(task: Task): readonly AgentOfTask[] {
		const agents = this.ports.host.agents();
		return agentsOfTask(
			task,
			agents,
			agentsTaken(task, this.ports.store.tasks(), agents),
			this.#resumeObstacles,
			this.ports.host.workspaceAt,
		);
	}

	starting(id: TaskId): boolean {
		return [...this.#starts].some((one) => one.taskId === id);
	}

	/** Every agent's status kept as `agents` say it now; returned: as it was kept before. */
	takeStatuses(agents: readonly Agent[]): ReadonlyMap<AgentId, AgentStatus> {
		const before = new Map(this.#status);
		this.#status.clear();
		for (const agent of agents) this.#status.set(agent.id, agent.workStatus);
		return before;
	}

	/**
	 * Whether a start's agent is at its words: a turn running, or a turn that
	 * reached its CLI's prompt (it waits on the person, and is not
	 * working, `agentWorks`). Words only queued for it are not a turn.
	 */
	startedTurn(id: TaskId): boolean {
		const task = this.ports.store.task(id);
		if (task === undefined) return false;
		// Came up, and its turn stopped at a usage limit or for want
		// of a sign-in: over.
		const agents = this.ports.host.agents();
		if (this.waitsOnPerson(id, agents)) return true;
		const taken = agentsTaken(task, this.ports.store.tasks(), agents).filter(
			turnReadable,
		);
		return workOf(taken).has("turn") || taken.some(agentWaitsOnPerson);
	}

	/** How many entries each keyed structure holds (`retainedCounts`). */
	retained() {
		return { status: this.#status.size, starts: this.#starts.size };
	}
}
