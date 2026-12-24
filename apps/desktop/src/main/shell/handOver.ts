/**
 * What the person puts under the orchestrator's management from the window,
 * and what it lets go of: an Agent row's Manage with Orchestrator, `Cmd+Q
 * Shift+M` on the selected Agent. `agent manage` is the orchestrator's own
 * word and is not said here.
 */

import type { AppModel } from "../../model/appModel.js";
import {
	agentId as parseAgentId,
	type AgentId,
	type WorkspaceId,
} from "../../model/ids.js";
import { namedFailure } from "../../model/failure.js";
import type { IntentOutcome, UserIntent } from "../../model/intents.js";
import { Refusal } from "../../model/refusal.js";
import { agentUnmanageable } from "../../model/rowOffers.js";
import { terminalAgentRefusal } from "../../model/turns.js";
import type { LateServices } from "./lateServices.js";
import type { Notices } from "./notices.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";

export interface HandOverPorts {
	readonly model: () => AppModel;
	readonly services: Pick<LateServices, "orchestrator">;
	readonly repositories: () => Pick<RepositoryStatusWatcher, "of">;
	readonly dispatch: (intent: UserIntent) => Promise<IntentOutcome>;
	/** An Agent as the person knows it. */
	readonly agentCalled: (agentId: AgentId) => string;
	readonly notices: Pick<Notices, "sayFailure">;
}

export class HandOver {
	readonly #ports: HandOverPorts;

	constructor(ports: HandOverPorts) {
		this.#ports = ports;
	}

	/**
	 * An Agent row menu's (or chord's) Manage with Orchestrator: the person's
	 * act, so the orchestrator is told. A refusal (the orchestrator's own
	 * Agent, a terminal) is said on the toast: nothing else on screen moves.
	 */
	manageAgent(agentId: AgentId): void {
		const { agentCalled, notices } = this.#ports;
		void this.agent(parseAgentId(agentId)).catch(
			notices.sayFailure(
				`${agentCalled(agentId)} を Orchestrator の管理下に置く処理`,
			),
		);
	}

	/** The orchestrator lets go of a Workspace; a refusal is said, not dropped. */
	releaseWorkspace(workspaceId: WorkspaceId): void {
		void this.#ports
			.dispatch({
				type: "set_workspace_managed",
				workspaceId,
				managed: false,
			})
			.catch(
				this.#ports.notices.sayFailure(
					"ワークスペースを Orchestrator の管理から外す処理",
				),
			);
	}

	/**
	 * The person handing an Agent over to the orchestrator. The flag moves
	 * (`set_agent_managed`: its Workspace goes under management with it), and
	 * the orchestrator is told so it adopts the Agent
	 * (`LeaderTurns.handedOver`). Never the orchestrator itself; a press that
	 * changes nothing tells nothing.
	 */
	async agent(agentId: AgentId): Promise<IntentOutcome> {
		const { services, model, agentCalled, dispatch, notices } = this.#ports;
		const before = model().agent(agentId);
		const never =
			before &&
			agentUnmanageable(before, services.orchestrator.orchestratorAgentId);
		if (never === "orchestrator")
			throw namedFailure(
				new Refusal(
					"Orchestrator 自身は管理下に置けません。ほかのものを管理する側です。",
				),
			);
		if (never === "terminal")
			throw namedFailure(
				new Refusal(
					terminalAgentRefusal(`${agentCalled(agentId)} は管理できません`),
				),
			);
		const taken = before !== undefined && before.managed !== true;
		const settled = await dispatch({
			type: "set_agent_managed",
			agentId,
			managed: true,
		});
		if (taken) {
			const workspaceId = model().agent(agentId)?.workspaceId;
			const branch = this.#ports.repositories().of(workspaceId)?.branch;
			void services.orchestrator.leaderTurns
				.handedOver(agentId, branch ?? undefined)
				.catch(
					notices.sayFailure(
						`${agentCalled(agentId)} を引き受けたことを Orchestrator に伝える処理`,
					),
				);
		}
		return settled;
	}
}
