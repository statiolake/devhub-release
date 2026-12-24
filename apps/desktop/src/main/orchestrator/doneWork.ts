/**
 * In which of the orchestrator's Workspaces its work is over
 * (`docs/orchestrator.md`, "The orchestrator's work in the Sidebar"): what the
 * done sweep closes (`autoClose.ts`). Read off the tasks, their agents and the
 * last reading of the invariant each time it is asked, never kept.
 */

import type { Agent } from "../../model/agent.js";
import { agentAtTurn, type AgentStatus } from "../../model/agentStatus.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import { orchestratorsAgent } from "../../model/sidebarOrder.js";
import type { Workspace } from "../../model/workspace.js";
import type { BoardWire } from "./boardWire.js";
import type { DirectTalk } from "./directTalk.js";
import type { InvariantWatch } from "./invariantWatch.js";
import type { Members } from "./members.js";
import type { MemberRuns } from "./runBackground.js";
import type { TaskStore } from "./taskStore.js";

export interface DoneWorkPorts {
	readonly store: Pick<TaskStore, "tasks">;
	readonly members: Pick<Members, "agentsOf" | "taskOf">;
	readonly runs: Pick<MemberRuns, "startsIn">;
	readonly invariant: Pick<InvariantWatch, "agent" | "read">;
	readonly directTalk: Pick<DirectTalk, "isDirectTalk">;
	readonly board: Pick<BoardWire, "adoptionFailure">;
	/** The orchestrator, while it is there. */
	readonly leader: () => string | undefined;
}

export class DoneWork {
	constructor(private readonly ports: DoneWorkPorts) {}

	/** The Workspaces held for a start prepared in them that has not come up yet. */
	heldForStart(): ReadonlySet<WorkspaceId> {
		return new Set(this.ports.runs.startsIn().keys());
	}

	/**
	 * Of `workspaces`, those nothing of the orchestrator's is open in: no open
	 * task has an agent there or had its last one there, no start is prepared
	 * there, and none of its agents there works or needs action. None before
	 * the first reading: what needs action is not known yet. `statusOf`: what
	 * an agent is doing, with those shown in its conversation (`drawnStatus`).
	 */
	doneOf<W extends Pick<Workspace, "id" | "agents">>(
		workspaces: readonly W[],
		statusOf: (agent: Agent) => AgentStatus,
	): readonly W[] {
		if (!this.ports.invariant.read) return [];
		const open = new Set([
			...this.heldForStart(),
			// A timer's scratch task is the leader's own, and holds nothing.
			...this.ports.store
				.tasks()
				.filter((task) => task.ephemeral !== true)
				.flatMap((task) => this.ports.members.agentsOf(task))
				.map((one) => one.workspaceId),
		]);
		return workspaces.filter(
			(workspace) =>
				!open.has(workspace.id) &&
				!workspace.agents.some(
					(agent) => this.#orchestrators(agent) && this.#busy(agent, statusOf),
				),
		);
	}

	#orchestrators(agent: Agent): boolean {
		return (
			agent.id !== this.ports.leader() &&
			orchestratorsAgent({
				managed: agent.managed,
				direct: this.ports.directTalk.isDirectTalk(agent.id),
			})
		);
	}

	#busy(agent: Agent, statusOf: (agent: Agent) => AgentStatus): boolean {
		const status = statusOf(agent);
		const task = this.ports.members.taskOf(agent.id);
		return (
			agentAtTurn(status) ||
			status === "unknown" ||
			(task !== undefined && task.ephemeral !== true) ||
			this.#needsAction(agent.id)
		);
	}

	#needsAction(id: AgentId): boolean {
		return (
			this.ports.invariant.agent(id)?.needs !== undefined ||
			this.ports.board.adoptionFailure(id) !== undefined
		);
	}
}
