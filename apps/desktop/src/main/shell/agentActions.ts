/**
 * What the person has DevHub say to an Agent (`[agent_actions]`): the
 * actions there are, one said by a Smart Button, one said by itself when it is
 * due (`model/automaticActions.ts`), and the sheet it is looked at on first
 * where the action asks for that. An Issue's first message is said here too
 * (`issueAssignments.ts`).
 */

import { settingsPath } from "../../model/menuPath.js";
import { type Notices } from "./notices.js";
import type { AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentProfileKind } from "../../model/agentProfile.js";
import type { LateServices } from "./lateServices.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import type { ConfiguredAgentAction } from "../../model/configTables/agentActions.js";
import { workspaceFailure } from "../../model/failure.js";
import { shellWindow } from "./shellWindow.js";
import type { AgentActionWire } from "../../ipc/agentActions.js";
import {
	enabledActions,
	renderAgentAction,
	smartButtonValues,
	unfilledIn,
	type ActionValues,
} from "../../model/agentActions.js";
import type { PersonsAct } from "../questions/personsAct.js";
import { AutomaticActions } from "../../model/automaticActions.js";
import type { RepositoryStatusWatcher } from "./repositoryStatus.js";

export interface AgentActionsPorts {
	readonly config: () => Config;
	readonly model: () => AppModel;
	readonly services: LateServices;
	readonly notices: Notices;
	readonly repositoryOf: RepositoryStatusWatcher["of"];
	readonly look: (id: WorkspaceId) => Promise<void>;
	readonly agentCalled: AppModel["agentCalled"];
	/** What an Agent waits to be told changed: every page draws it. */
	readonly changed: () => void;
}

export class AgentActions {
	readonly #ports: AgentActionsPorts;
	readonly #automatic = new AutomaticActions();

	constructor(ports: AgentActionsPorts) {
		this.#ports = ports;
	}

	/**
	 * The trigger travels with each one rather than being worked out from its id:
	 * a person may have three commit buttons and none of them is called
	 * `commit_changes`.
	 */
	wire(): readonly AgentActionWire[] {
		return enabledActions(this.#ports.config()).map((action) => ({
			trigger: action.trigger,
			id: action.id,
			displayName: action.display_name,
			button: action.button,
		}));
	}

	/**
	 * Every way this can fail is a refusal with words, because the alternative is
	 * a button that does nothing and says nothing.
	 */
	async run(
		agentId: AgentId,
		actionId: string,
		act?: PersonsAct,
	): Promise<void> {
		const agent = this.#ports.model().agent(agentId);
		if (!agent) throw workspaceFailure("そのエージェントは動いていません。");
		const config = this.#ports.config();
		const action = enabledActions(config).find((one) => one.id === actionId);
		if (!action) {
			throw workspaceFailure(
				config.agent_actions.some((one) => one.id === actionId)
					? `Agent Action \`${actionId}\` はオフになっています。${settingsPath("Actions")} でオンにしてください。`
					: `設定に \`${actionId}\` という Agent Action はありません。${settingsPath("Actions")} を確かめてください。`,
			);
		}
		this.#automatic.answered(agent.id, action.trigger);
		// The message names the branch, the pull request and what is wrong with
		// it as they are now. Old values are no reason to hold it back: where
		// GitHub does not answer soon, it goes with the last known.
		await this.#ports.look(agent.workspaceId);
		this.say(
			agent.id,
			agent.profile.kind,
			action,
			smartButtonValues(this.#ports.repositoryOf(agent.workspaceId)),
			action.confirm_before_send,
			act,
		);
	}

	/**
	 * One that cannot be sent says why, app-wide: nobody pressed anything for
	 * it to be refused under.
	 */
	runDue(): void {
		const actions = enabledActions(this.#ports.config());
		const firings = this.#automatic.observe(
			this.#ports.model().workspaces.flatMap((workspace) =>
				workspace.agents.map((agent) => ({
					agent,
					repository: this.#ports.repositoryOf(agent.workspaceId),
				})),
			),
			actions,
		);
		for (const firing of firings) {
			console.log(
				`[devhub] automatic action ${firing.actionId} for ${firing.agentId} (${firing.trigger})`,
			);
			void this.run(firing.agentId, firing.actionId).then(
				() => {
					this.#ports.changed();
				},
				this.#ports.notices.sayFailure(
					`${this.#ports.agentCalled(firing.agentId)} の自動アクション`,
				),
			);
		}
	}

	/**
	 * Every template DevHub says goes through here, the Issue flow's first
	 * message and the Smart Buttons alike, so whether it is looked at first has
	 * one answer.
	 *
	 * `asked`: the action's own `confirm_before_send`, but for `devhub --tell`:
	 * a command line is the decision, and a sheet drawn over the person's
	 * window for it would be a question nobody there asked (`false`).
	 *
	 * A message with a variable of DevHub's that has no value is looked at
	 * whatever was asked: it would go with the hole in it, and nobody wrote the
	 * wording to be sent like that.
	 *
	 * `act`: the person's press that asks for it; none: the sheet comes up by
	 * itself (`model/quiet.ts`).
	 */
	say(
		agentId: AgentId,
		kind: AgentProfileKind,
		action: ConfiguredAgentAction,
		values: ActionValues,
		asked: boolean = action.confirm_before_send,
		act?: PersonsAct,
	): void {
		const text = renderAgentAction(action, values, kind);
		const review = asked || unfilledIn(text).length > 0;
		const injectionId = this.#ports.services.agents.adapter.queueInjection({
			agentId,
			text,
			origin: "injection",
			review,
		});
		if (!review) return;
		// The sheet goes up *now*, over an Agent that is still starting behind
		// it. That simultaneity is the point: the person reads and edits while
		// the program boots, and whichever of the two finishes last is what the
		// send waits on.
		shellWindow().modals.openModal(
			{
				kind: "injection-review",
				agentId,
				injectionId,
				actionName: action.display_name,
				text,
			},
			act,
		);
	}
}
