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
	/** The settings as they are when asked. */
	readonly config: () => Config;
	readonly model: () => AppModel;
	/** What DevHub runs from its start on; an action pressed before is refused in words. */
	readonly services: LateServices;
	readonly notices: Notices;
	/** The branch and the pull request of a Workspace, as they were last read. */
	readonly repositoryOf: RepositoryStatusWatcher["of"];
	/**
	 * What is old of the same, read again; settles soon either way
	 * (`RepositoryStatusWatcher.looked`).
	 */
	readonly look: (id: WorkspaceId) => Promise<void>;
	/** An Agent as the person knows it. */
	readonly agentCalled: AppModel["agentCalled"];
	/** What an Agent waits to be told changed: every page draws it. */
	readonly changed: () => void;
}

export class AgentActions {
	readonly #ports: AgentActionsPorts;
	/** What each Agent's automatic actions have already sent. See `runDue`. */
	readonly #automatic = new AutomaticActions();

	constructor(ports: AgentActionsPorts) {
		this.#ports = ports;
	}

	/**
	 * The actions that exist, in the order they are arranged.
	 *
	 * The trigger travels with each one rather than being worked out from its
	 * id: a person may have three commit buttons and none of them is called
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
	 * Say one of the configured actions to an Agent that is already running.
	 *
	 * The same machinery as the Issue flow's first message and deliberately so:
	 * the wording is the person's, the variables are filled in here, the skill
	 * notation is translated for whichever agent is being spoken to, and the
	 * text is held until the agent is at its prompt (`heldRecord.ts`). What
	 * differs is only what fired it.
	 *
	 * Every way this can fail is a refusal with words, because the alternative
	 * is a button that does nothing and says nothing. An agent that has gone, an
	 * id the config does not mention — a person editing `agent_actions` by hand
	 * can produce that — and a workspace whose branch cannot be read all say so
	 * where the button was pressed.
	 *
	 * `act`: the press of the person's that sends it (`Modals.act`); none
	 * for one that goes by itself.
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
		// Sent by hand, it answers whatever its trigger stands for now, so an
		// automatic action does not send it a second time.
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
	 * Send whatever automatic actions are due (`model/automaticActions.ts`).
	 *
	 * Read on the two clocks its conditions move on — the projection (an
	 * Agent's status, a box ticked) and the repository status (a pull
	 * request's comments and CI) — and sent the way a Smart Button sends, so
	 * an automatic action is exactly the button pressed at the moment it
	 * appeared. One that cannot be sent says why, app-wide: nobody pressed
	 * anything for it to be refused under.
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
	 * Compose one action for one Agent and put it where it will be sent.
	 *
	 * Every template DevHub says goes through here — the Issue flow's first
	 * message and the Smart Buttons alike — because they are one act
	 * with one difference: what fired it. Rendering, the review decision, and
	 * the sheet are therefore written once. A second caller that queued its own
	 * text directly would be a second answer to "does this get looked at first",
	 * and one of the two answers would eventually be the wrong one.
	 *
	 * `confirm_before_send` is the action's, not the caller's. A short, standing
	 * instruction like "commit what is here" is right every time and can be
	 * turned off; anything a person wants to glance at first stays on, which is
	 * the default because a sheet nobody wanted costs a keystroke and a sentence
	 * nobody read costs a turn of somebody's agent. The one caller that says
	 * otherwise is `devhub --tell`: a command line is the decision, and a sheet
	 * drawn over the person's window for it would be a question nobody there
	 * asked (`false`), and one whose message would have a hole is refused there
	 * before anything is started (`issueAssignments.ts`).
	 *
	 * A message with a variable of DevHub's that has no value is looked at
	 * whatever the action says: it would go with the hole in it, and nobody
	 * wrote the wording to be sent like that.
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
