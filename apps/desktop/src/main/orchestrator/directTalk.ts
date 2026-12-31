/**
 * Direct talk (`TaskAgent.directTalk`): the person talks with a task's agent
 * themself.
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { shortId, agentMark } from "../../model/idNames.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId, TaskId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import type { PlanReview } from "./planReview.js";
import { directEnterMessage } from "./memberMessages.js";
import { DIRECT_TALK } from "../../model/directTalk.js";
import type { Task } from "../../model/tasks.js";
import { recordTaking } from "../../model/taskPresence.js";
import { type TaskAgent, talkedWith } from "../../model/taskAgents.js";
import type { TaskStore } from "./taskStore.js";
import {
	isDevhubs,
	isPersonInput,
	isScriptLine,
	type OrchestratorEvent,
} from "./events.js";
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

export interface DirectTalkPorts
	extends Pick<OrchestratorLoop, "now" | "publish" | "observe"> {
	readonly host: Pick<OrchestratorServicePorts, "agent" | "agents" | "log">;
	readonly store: Pick<
		TaskStore,
		"setDirectTalk" | "task" | "tasks" | "worked"
	>;
	readonly memory: LeaderMemory;
	readonly members: Members;
	readonly memberWords: MemberWords;
	readonly ledger: Ledger;
	readonly leaderTurns: LeaderTurns;
	readonly heads: CardHeads;
	readonly reviews: PlanReview;
}

/** That it holds is on the task: it outlives a restart. */
export class DirectTalk {
	constructor(private readonly ports: DirectTalkPorts) {}

	/**
	 * The agents the person has just written to from their composer, until
	 * they are seen to take it up: `armed` once seen not working (a message
	 * held mid-turn starts the turn after the one running).
	 */
	readonly #direct = new Map<AgentId, { armed: boolean }>();

	/**
	 * From its own composer in the window — the conversation IPC's submit, and
	 * nothing else (`agent send`, the orchestrator's events and templates never
	 * come here). What it returns goes before their words, in the same message.
	 */
	personSent(agentId: AgentId): string | undefined {
		const live = this.ports.host.agent(agentId);
		if (live === undefined) return undefined;
		this.#direct.set(agentId, { armed: live.status !== "working" });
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
			!this.ports.leaderTurns.leads(agentId) &&
			(this.ports.members.taskOf(agentId) !== undefined ||
				this.ports.members.managed(agentId))
		);
	}

	/**
	 * It is on an open task, whose loop and leader are what direct talk holds. One
	 * managed on no task is `orchestrated` and has nothing to hold.
	 */
	canDirectTalk(
		agentId: AgentId,
		roster: readonly Agent[] = this.ports.host.agents(),
	): boolean {
		return (
			!this.ports.leaderTurns.leads(agentId) &&
			this.ports.members.taskOf(agentId, roster) !== undefined
		);
	}

	directTalkTasks(): ReadonlySet<TaskId> {
		return new Set(
			this.ports.store
				.tasks()
				.filter((task) => talkedWith(task).length > 0)
				.map((task) => task.id),
		);
	}

	/** And since when. */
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
	 * Not dispatched while the person talks with them. The person's own acts
	 * (`person.*`) and DevHub's go as ever. A state line that stands is held in
	 * the fork queue instead (`holds`), so what was said is not said again after.
	 */
	heldByDirectTalk(event: OrchestratorEvent): boolean {
		if (isPersonInput(event) || isDevhubs(event) || isScriptLine(event))
			return false;
		const direct = this.ports.store.tasks().flatMap((task) =>
			talkedWith(task).map((one) => ({
				agentId: one.agentId,
				taskId: task.id,
			})),
		);
		if (direct.length === 0) return false;
		const agentIds = new Set(direct.map((one) => one.agentId));
		const taskIds = new Set(direct.map((one) => one.taskId));
		const subjects = forkSubjects([event]);
		return (
			subjects.length > 0 &&
			subjects.every(
				(one) =>
					(one.kind === "agent" && agentIds.has(one.id)) ||
					(one.kind === "task" && taskIds.has(one.id)),
			)
		);
	}

	isDirectTalk(agentId: AgentId, roster?: readonly Agent[]): boolean {
		return this.talkOf(agentId, roster) !== undefined;
	}

	/**
	 * The person's act (its pane's banner, or writing to it). `byInput`: the
	 * notice is returned, for the caller to put before the person's words, instead
	 * of sent. The notice, when on.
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
					`${DIRECT_TALK}にはタスクに付いたエージェントが要ります。リーダーが止めておくものがありません。`,
				);
			throw new Refusal("このエージェントは Orchestrator の管理下にありません");
		}
		const { task } = found;
		this.ports.store.setDirectTalk(found.record.agentId, this.ports.now());
		this.ports.host.log(
			`[direct] ${taskMark(task.number)}: the person talks with ${agentMark(agentId)} directly: its deliveries held`,
		);
		if (options.byInput !== true)
			this.ports.memory.deliver(
				agentId,
				{ text: directEnterMessage(task.number) },
				{
					ofDirectTalk: true,
				},
			);
		this.ports.publish();
		return directEnterMessage(task.number);
	}

	#leaveDirectTalk(agentId: AgentId, task: Task): void {
		this.ports.store.setDirectTalk(
			this.#recordOf(agentId)?.record.agentId ?? agentId,
			undefined,
		);
		this.ports.host.log(
			`[direct] ${taskMark(task.number)}: the person ended direct talk with ${agentMark(agentId)}`,
		);
		this.#directTalkOver(agentId, task.id);
		this.ports.observe();
	}

	/**
	 * The member is told by the task's `instruction`, sent by the loop (which held
	 * its words while the person talked), and the leader catches up on the
	 * conversation by the notice `direct_talk`.
	 */
	#directTalkOver(agentId: AgentId, taskId: TaskId): void {
		const store = this.ports.store;
		const task = store.task(taskId);
		if (task === undefined) return;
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
	 * working since the last projection: set going from the person's own composer,
	 * and the orchestrator's to follow, it is an act of theirs the plan review
	 * counts.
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
