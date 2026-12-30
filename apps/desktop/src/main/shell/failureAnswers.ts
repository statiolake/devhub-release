/**
 * What the person presses under a failure: an Agent's remedies
 * (`model/agentFailureNotice.ts`), and a Workspace asked for again.
 */

import type { MachineId } from "../../model/machineId.js";
import {
	agentFailureNotice,
	type AgentFailureRemedy,
	agentRetry,
	retryRefusal,
} from "../../model/agentFailureNotice.js";
import type { AppModel } from "../../model/appModel.js";
import { type AgentId, type WorkspaceId } from "../../model/ids.js";
import { requestedPath } from "../../model/intents.js";
import { Refusal } from "../../model/refusal.js";
import { failureStack, namedFailure } from "../../model/failure.js";
import { runtimeFor } from "../runtime/registry.js";
import {
	openCliTerminal,
	openSignInTerminal,
	type AgentCliPlace,
	type CliTerminals,
} from "./agentCliTerminal.js";
import type { AnsweredCloses } from "./answeredCloses.js";
import type { CloseQuestions } from "./closeQuestions.js";
import type { LateServices } from "./lateServices.js";
import type { MachineReach } from "./machineReach.js";
import type { Notices } from "./notices.js";
import { machineOf } from "./workspaceMachines.js";
import type { ChordEffects } from "./keyboard.js";
import { pickFolder } from "./workspaceOpeningCalls.js";
import type { WorkspaceOpenings } from "./workspaceOpenings.js";
import { AgentNotOpen } from "../../model/notOpen.js";
import { openAgent } from "./openNamed.js";
import type { Operations } from "./operations.js";
import type { GuiConversations } from "./agentConversations.js";

export interface FailureAnswersPorts {
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly notices: Notices;
	readonly machines: Pick<MachineReach, "reach">;
	readonly openings: Pick<WorkspaceOpenings, "again">;
	readonly closeQuestions: Pick<CloseQuestions, "closeAgent" | "restartAgent">;
	/** For whoever cannot be asked. */
	readonly closes: Pick<AnsweredCloses, "restartAgent">;
	readonly dispatch: Operations["dispatch"];
	readonly dispatchOwn: Operations["dispatchOwn"];
	readonly session: GuiConversations["session"];
	readonly terminals: CliTerminals;
}

const ON_NO_MACHINE = "のワークスペースは、DevHub の知るマシンにありません。";

export class FailureAnswers {
	readonly #ports: FailureAnswersPorts;

	constructor(ports: FailureAnswersPorts) {
		this.#ports = ports;
	}

	readonly commandActs = {
		"open-cli-in-terminal": ({ agentId }) => this.openCliInTerminal(agentId),
		"retry-workspace": ({ workspaceId }) => this.retryWorkspace(workspaceId),
		"locate-workspace": ({ workspaceId }) => {
			return pickFolder().then((path) => {
				if (path !== undefined)
					this.#ports.dispatchOwn({
						kind: "locate_workspace",
						workspaceId: workspaceId,
						path: requestedPath(path),
					});
			});
		},
	} satisfies Partial<ChordEffects>;

	/**
	 * A remedy pressed on an Agent's failure notice, in its page. A press that
	 * crossed the failure's end, or its change to another, does nothing: what it
	 * answered is gone. Rejects with its own failure, said by the page that
	 * pressed it.
	 */
	async answer(agentId: AgentId, remedy: AgentFailureRemedy): Promise<void> {
		const agent = this.#ports.model().agent(agentId);
		if (
			agent?.failure === undefined ||
			!agentFailureNotice(agent, agent.failure).remedies.some(
				(one) => one.remedy === remedy,
			)
		)
			return;
		await this.#carryOut(agent.id, remedy);
	}

	async #carryOut(id: AgentId, remedy: AgentFailureRemedy): Promise<void> {
		switch (remedy) {
			case "follow_again": {
				const conversation =
					await this.#ports.services.agents.conversations.of(id);
				await conversation.followAgain();
				return;
			}
			case "start_again":
				await this.startAgain(id);
				return;
			case "close":
				// Asked first where something is lost.
				await this.#ports.closeQuestions.closeAgent(id);
				return;
			case "restart":
				await this.#ports.closeQuestions.restartAgent(id);
				return;
			case "sign_in_terminal":
				await openSignInTerminal(this.#cliPlace(id), this.#ports.terminals);
				return;
			case "open_cli_in_terminal":
				await this.openCliInTerminal(id);
				return;
		}
	}

	/** Its failure's 「再試行」, whichever it is now. */
	async again(agentId: AgentId): Promise<void> {
		const agent = this.#ports.model().agent(agentId);
		if (agent?.failure === undefined) return;
		const retry = agentRetry(agent, agent.failure);
		if (retry !== undefined) await this.#carryOut(agentId, retry);
	}

	/**
	 * A stopped member's 「再試行」 (`MemberStops.retryStop`): what its failure's
	 * notice would do. Where the notice asks before a restart this does not: a
	 * stopped CLI runs nothing, and DevHub itself presses this one once a network
	 * is back. Rejects with why it could not.
	 */
	async retryStopped(agentId: AgentId): Promise<void> {
		const agent = openAgent(this.#ports.model(), agentId);
		const retry = agentRetry(agent, agent.failure);
		if (retry === undefined)
			throw new Refusal(retryRefusal(agent, agent.failure));
		if (retry === "restart") await this.#ports.closes.restartAgent(agentId);
		else await this.#carryOut(agentId, retry);
	}

	/**
	 * For an Agent whose machine is held for a Tailscale sign-in that failed, or
	 * whose start failed there: the machine is asked again, which signs in again
	 * where the last sign-in did not finish, and the round it ends with says what
	 * stands now.
	 */
	async startAgain(agentId: AgentId): Promise<void> {
		const workspace = this.#ports.model().workspaceForAgent(agentId);
		if (workspace === undefined) throw namedFailure(new AgentNotOpen(agentId));
		const machine = workspace.machine;
		if (machine === undefined)
			throw namedFailure(
				new Refusal(
					`${agentId} ${ON_NO_MACHINE}`,
					`このエージェント${ON_NO_MACHINE}`,
				),
			);
		// Not awaited: it may wait on the person signing in, which the
		// machine's notice says meanwhile.
		void this.#ports.machines.reach(machine);
		if (workspace.state.kind === "failed") {
			this.#ports.openings.again(workspace.id);
			return;
		}
		this.#ports.services.agents.retryStart(agentId);
		if (this.#ports.model().agent(agentId)?.launch?.kind === "failed") {
			this.#ports.dispatchOwn({ kind: "retry_agent_launch", agentId });
			return;
		}
		await this.#ports.dispatch({
			kind: "reconcile_agent",
			agentId,
		});
	}

	/**
	 * `machine` is connected again: its Agents whose conversations DevHub gave up
	 * following for want of it are followed again. A link lost for a few minutes
	 * is given up on (`HostGaveUp`), and a machine can be away for longer than
	 * that.
	 */
	followAgainOn(machine: MachineId): void {
		for (const workspace of this.#ports.model().workspaces) {
			if (workspace.machine !== machine) continue;
			for (const agent of workspace.agents)
				this.answer(agent.id, "follow_again").catch((error: unknown) => {
					// Its notice stands, with the same button.
					console.error(
						`[devhub] ${agent.id} was not followed again as its machine connected:`,
						failureStack(error),
					);
				});
		}
	}

	/**
	 * `openCliTerminal`, for the row's menu, the command and a failure. The Agent
	 * is left as it is.
	 */
	async openCliInTerminal(id: AgentId): Promise<void> {
		const place = this.#cliPlace(id);
		// A conversation that cannot be read, which this is for, leaves the
		// session DevHub has on record.
		const session = await this.#ports.session(id);
		const said = await openCliTerminal(place, session, this.#ports.terminals);
		this.#ports.notices.report({ level: "info", ...said });
	}

	#cliPlace(id: AgentId): AgentCliPlace {
		const place = this.#ports.model().agentPlace(id);
		if (place === undefined)
			throw new Refusal(
				"このエージェントはもういないため、ターミナルを開きませんでした。",
			);
		const { agent, workspace } = place;
		const { machine } = workspace;
		const account = this.#ports.services.billing.claudeAccounts.currentEnv({
			agentId: id,
			machine,
			profile: agent.profile.id,
		});
		return {
			agent,
			workspace,
			runtime: runtimeFor(workspace.location),
			...(account === undefined ? {} : { account }),
			onApiKey: this.#ports.services.billing.apiFallback.onApi(id),
		};
	}

	async retryWorkspace(workspaceId: WorkspaceId): Promise<void> {
		const machine = machineOf(this.#ports.model(), workspaceId);
		if (this.#ports.model().workspace(workspaceId)?.state.kind === "failed") {
			// Its opening waits for the machine, and says so on its row.
			if (machine !== undefined) void this.#ports.machines.reach(machine);
			this.#ports.openings.again(workspaceId);
			return;
		}
		if (machine !== undefined && !(await this.#ports.machines.reach(machine)))
			return;
		if (
			this.#ports.model().workspace(workspaceId)?.state.kind === "unavailable"
		)
			this.#ports.dispatchOwn({ kind: "retry_workspace", workspaceId });
	}
}
