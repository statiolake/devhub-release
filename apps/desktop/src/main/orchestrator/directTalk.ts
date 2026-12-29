/**
 * Direct talk (`TaskAgent.directTalk`): the person talks with a task's agent
 * themself. Meanwhile DevHub delivers nothing to it and runs no leader turn
 * about its task; once it is over, the leader is told to catch up.
 */

import { subjectKey } from "../../model/subject.js";
import { shortId } from "../../model/idNames.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId } from "../../model/ids.js";
import { taskMark, type TaskId } from "../../model/orchestrationIds.js";
import type { PlanReview } from "./planReview.js";
import { directEnterMessage } from "./memberMessages.js";
import { DIRECT_TALK } from "../../model/directTalk.js";
import type { Task } from "../../model/tasks.js";
import { recordTaking } from "../../model/taskPresence.js";
import type { TaskAgent } from "../../model/taskAgents.js";
import type { TaskStore } from "./taskStore.js";
import { isScriptLine, type OrchestratorEvent } from "./events.js";
import { injected } from "../../model/injectedTexts.js";
import { forkSubjects } from "./forkDelivery.js";
import { Refusal } from "../../model/refusal.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";
import type { CardHeads } from "./cardHeads.js";
import type { Members } from "./members.js";
import type { MemberWords } from "./memberWords.js";
import type { Ledger } from "./ledger.js";
import type { LeaderTurns } from "./leaderTurns.js";
import { talkedWith } from "../../model/taskAgents.js";

export interface DirectTalkPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "agent" | "agents" | "log">;
	readonly store: Pick<
		TaskStore,
		"orchestratorAgentId" | "setDirectTalk" | "task" | "tasks" | "worked"
	>;
	readonly memory: LeaderMemory;
	readonly now: () => number;
	readonly members: Members;
	readonly memberWords: MemberWords;
	readonly ledger: Ledger;
	readonly leaderTurns: LeaderTurns;
	readonly heads: CardHeads;
	readonly reviews: PlanReview;
	readonly publish: () => void;
	readonly observe: () => void;
}

/**
 * Whether the person talks to an agent themself, since when, and what of it
 * the leader is told. That it holds is on the task (it outlives a restart);
 * here is only what was just written and is not seen taken up yet.
 */
export class DirectTalk {
	constructor(private readonly ports: DirectTalkPorts) {}

	/**
	 * The agents the person has just written to from their composer, until
	 * they are seen to take it up: `armed` once seen not working (a message
	 * held mid-turn starts the turn after the one running).
	 */
	readonly #direct = new Map<AgentId, { armed: boolean }>();

	/**
	 * The person sent `agentId` a message from its own composer in the window
	 * — the conversation IPC's submit, and nothing else (`agent send`, the
	 * orchestrator's events and templates never come here). It counts as an
	 * act of theirs once the agent is seen to start on it (`watchWorking`).
	 */
	personSent(agentId: AgentId): string | undefined {
		const live = this.ports.host.agent(agentId);
		if (live === undefined) return undefined;
		this.#direct.set(agentId, { armed: live.status !== "working" });
		// Writing to an agent the orchestrator manages starts direct talk:
		// the notice goes before their words, in the same message.
		// On no task there is nothing to hold for it: the words just go.
		if (this.isDirectTalk(agentId) || !this.canDirectTalk(agentId))
			return undefined;
		return this.setDirectTalk(agentId, true, { byInput: true });
	}

	/**
	 * Whether the orchestrator answers for `agentId`: bound to an open
	 * task, or managed — and not the orchestrator itself.
	 */
	orchestrated(agentId: AgentId): boolean {
		return (
			!this.#leaders(agentId) &&
			(this.ports.members.taskOf(agentId) !== undefined ||
				this.ports.members.managed(agentId))
		);
	}

	/** Whether `agentId` is the orchestrator itself, a fork of it included. */
	#leaders(agentId: AgentId): boolean {
		return (
			agentId === this.ports.store.orchestratorAgentId ||
			this.ports.leaderTurns.forkContext(agentId) !== undefined
		);
	}

	/**
	 * Whether direct talk can hold for `agentId`: on an open task, whose loop
	 * and leader are what it holds. One managed on no task is `orchestrated`
	 * and has nothing to hold.
	 */
	canDirectTalk(
		agentId: AgentId,
		roster: readonly Agent[] = this.ports.host.agents(),
	): boolean {
		return (
			!this.#leaders(agentId) &&
			this.ports.members.taskOf(agentId, roster) !== undefined
		);
	}

	/**
	 * The tasks whose agent the person is talking with now (direct talk,
	 * `TaskAgent.directTalk`): kept on the task, it outlives a restart.
	 */
	directTalkTasks(): ReadonlySet<TaskId> {
		return new Set(
			this.ports.store
				.tasks()
				.filter((task) => talkedWith(task).length > 0)
				.map((task) => task.id),
		);
	}

	/** The open task `agentId` is in direct talk on, and since when. */
	talkOf(
		agentId: AgentId,
		roster: readonly Agent[] = this.ports.host.agents(),
	): { readonly task: Task; readonly since: number } | undefined {
		const found = this.#recordOf(agentId, roster);
		const since = found?.record.directTalk;
		return found === undefined || since === undefined
			? undefined
			: { task: found.task, since };
	}

	/**
	 * The open task that takes `agentId` and the record of it that does
	 * (`recordTaking`): a continuation from the window included, before a
	 * save's observe takes the record to it.
	 */
	#recordOf(
		agentId: AgentId,
		roster: readonly Agent[] = this.ports.host.agents(),
	): { readonly task: Task; readonly record: TaskAgent } | undefined {
		const task = this.ports.members.taskOf(agentId, roster);
		const record =
			task === undefined ? undefined : recordTaking(task, agentId, roster);
		return task === undefined || record === undefined
			? undefined
			: { task, record };
	}

	/**
	 * Whether `event` is only about agents in direct talk, or their tasks:
	 * not dispatched while the person talks with them — a timer's firing,
	 * the sweep's 放置 lines. The person's own acts (`person.*`) and DevHub's
	 * go as ever. A state line that stands is held in the fork queue
	 * instead (`holds`), so what was said is not said again after.
	 */
	heldByDirectTalk(event: OrchestratorEvent): boolean {
		if (
			event.type.startsWith("person.") ||
			event.type.startsWith("devhub.") ||
			isScriptLine(event)
		)
			return false;
		const direct = this.ports.store.tasks().flatMap((task) =>
			talkedWith(task).map((one) => ({
				agentId: one.agentId,
				taskId: task.id,
			})),
		);
		if (direct.length === 0) return false;
		const agents = new Set(
			direct.map((one) => subjectKey({ kind: "agent", id: one.agentId })),
		);
		const tasks = new Set(
			direct.map((one) => subjectKey({ kind: "task", id: one.taskId })),
		);
		const subjects = [...forkSubjects([event])];
		return (
			subjects.length > 0 &&
			subjects.every((one) => agents.has(one) || tasks.has(one))
		);
	}

	/** Whether the person talks with `agentId` directly (direct talk). */
	isDirectTalk(agentId: AgentId, roster?: readonly Agent[]): boolean {
		return this.talkOf(agentId, roster) !== undefined;
	}

	/**
	 * Direct talk on or off for `agentId`, the person's act (its pane's
	 * banner, or writing to it). On: a fact on the agent's entry on its task
	 * (`TaskAgent.directTalk`) — the loop delivers nothing to it and runs no
	 * leader turn about the task meanwhile, the orchestrator's acts on it
	 * are refused (`TellService.directRefusal`), and the agent told. Off: the
	 * fact cleared, the agent told, and the leader catches up (`direct_talk`).
	 * `byInput`: the notice is returned, for the caller to put before the
	 * person's words, instead of sent. The notice, when on.
	 */
	setDirectTalk(
		agentId: AgentId,
		on: boolean,
		options: { readonly byInput?: boolean } = {},
	): string | undefined {
		const open = this.talkOf(agentId);
		if (!on) {
			if (open !== undefined) this.#leaveDirectTalk(agentId, open.task);
			return undefined;
		}
		if (open !== undefined) return undefined;
		const found = this.#recordOf(agentId);
		if (found === undefined) {
			if (this.ports.members.managed(agentId))
				throw new Refusal(
					"直接の会話にはタスクに付いたエージェントが要ります。リーダーが止めておくものがありません。",
				);
			throw new Refusal("このエージェントは Orchestrator の管理下にありません");
		}
		const { task } = found;
		this.ports.store.setDirectTalk(found.record.agentId, this.ports.now());
		this.ports.host.log(
			`[direct] ${taskMark(task.id)}: the person talks with agent=${shortId(agentId)} directly: its deliveries held`,
		);
		if (options.byInput !== true)
			this.ports.memory.deliver(agentId, directEnterMessage());
		this.ports.publish();
		return directEnterMessage();
	}

	/** Direct talk over: the fact cleared, the agent told, the leader to catch up. */
	#leaveDirectTalk(agentId: AgentId, task: Task): void {
		this.ports.store.setDirectTalk(
			this.#recordOf(agentId)?.record.agentId ?? agentId,
			undefined,
		);
		this.ports.host.log(
			`[direct] ${taskMark(task.id)}: the person ended direct talk with agent=${shortId(agentId)}`,
		);
		this.#directTalkOver(agentId, task.id);
		this.ports.observe();
	}

	/**
	 * Direct talk over: the member is told, as the task's `instruction` sent
	 * by the loop (which held its words while the person talked), and the
	 * leader catches up on the conversation by the notice `direct_talk`
	 * (the plan).
	 */
	#directTalkOver(agentId: AgentId, taskId: TaskId): void {
		const store = this.ports.store;
		const task = store.task(taskId);
		if (task === undefined) return;
		// The loop says DevHub's words as its notice (`instructionMessage`).
		this.ports.memberWords.words(taskId, "devhub", injected("direct_leave"));
		const short = shortId(agentId);
		this.ports.ledger.noticeOnce(
			taskId,
			"direct_talk",
			`マスターの${DIRECT_TALK}が終わりました。agent read ${short} で追いついてください。`,
		);
	}

	/**
	 * Every agent that went from waiting (idle, or stopped on a question) to
	 * working since the last projection: set going from the person's own
	 * composer, and the orchestrator's to follow, it is an act of theirs the
	 * plan review counts (`PlanReview.personActed`).
	 */
	watchWorking(agents: readonly Agent[], now: number): void {
		const before = this.ports.members.takeStatuses(agents);
		for (const agent of agents) {
			// A turn of work started or ended: who did the work last
			// (`TaskAgent.workedAt`). Upkeep is not work.
			const previous = before.get(agent.id);
			if (
				previous !== undefined &&
				(previous === "working") !== (agent.workStatus === "working") &&
				agent.turnFor !== "upkeep"
			) {
				this.ports.store.worked(agent.id, now);
				// A turn of a member ended: what it committed is read now.
				const task =
					previous === "working"
						? this.ports.members.taskOf(agent.id)
						: undefined;
				if (task !== undefined) this.ports.heads.readHead(task.id);
			}
			const mark = this.#direct.get(agent.id);
			// The person's `/compact`: upkeep they asked for, not their words.
			if (agent.turnFor === "upkeep" && mark?.armed === true)
				this.#direct.delete(agent.id);
			if (agent.workStatus !== "working") {
				if (mark !== undefined) mark.armed = true;
				continue;
			}
			const was = before.get(agent.id);
			if (was !== "idle" && was !== "waiting") continue;
			if (mark?.armed !== true) continue;
			this.#direct.delete(agent.id);
			if (this.orchestrated(agent.id)) this.ports.reviews.personActed();
		}
		const listed = new Set<AgentId>(agents.map((one) => one.id));
		for (const id of [...this.#direct.keys()])
			if (!listed.has(id)) this.#direct.delete(id);
	}

	/** What it holds, counted (`OrchestratorService.retainedCounts`). */
	retained(): {
		readonly direct: number;
	} {
		return {
			direct: this.#direct.size,
		};
	}
}
