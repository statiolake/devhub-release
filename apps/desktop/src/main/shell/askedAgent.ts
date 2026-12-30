/**
 * An Agent asked for: in the model, on its row and in its pane, at once, and
 * started later.
 */

import type { Operations, OperationsPorts } from "./operations.js";
import type { OpenAgent } from "../../model/appModel.js";
import {
	type AgentId,
	agentProfileId,
	type SessionId,
	type TaskId,
	type WorkspaceId,
} from "../../model/ids.js";
import { openWorkspace } from "./openNamed.js";
import type { AppCoordinator } from "../../model/coordinator.js";
import {
	goTo,
	type IntentFocus,
	type IntentOutcome,
	type UserIntent,
} from "../../model/intents.js";
import type { PanePlace } from "../../model/layoutTree.js";
import type { AgentStart, AgentStartOn } from "../../model/paneCommands.js";
import { Refusal } from "../../model/refusal.js";
import { sessionHeldWords } from "../cli/tell/words/agent.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import type { FailureAnswers } from "./failureAnswers.js";
import type { OpenSessions } from "./openSessions.js";
import { sayStartWaits, type PanesWaitPorts } from "./panesWait.js";

export interface AskedAgent {
	readonly id: AgentId;
	/** Its launch's end: refused when it failed, or the Agent was closed. */
	readonly started: Promise<IntentOutcome>;
}

export interface StartAwaitingTrust extends OpenAgent {
	readonly task: TaskId | undefined;
}

export type AskForAgent = Omit<
	Extract<UserIntent, { kind: "create_agent" }>,
	"kind"
>;

export interface AskedAgentsPorts {
	readonly coordinator: Pick<AppCoordinator, "agentOf" | "model">;
	readonly dispatch: Operations["dispatch"];
	readonly holder: OpenSessions["holder"];
	readonly tryAgain: FailureAnswers["again"];
	readonly waitsForTrust: OperationsPorts["waitsForTrust"];
	readonly questions: PanesWaitPorts["questions"];
}

export class AskedAgents {
	readonly #ports: AskedAgentsPorts;
	/**
	 * What each agent being launched is for, until it has started: its launch, and
	 * one tried again, read it from here.
	 */
	readonly #contexts = new Map<AgentId, SessionContext>();

	constructor(ports: AskedAgentsPorts) {
		this.#ports = ports;
	}

	/**
	 * The open Agent on `session`, gone to instead of a second one started
	 * beside it: two CLIs would write one record. One that failed is
	 * tried again on the way. Undefined: no open Agent is on it.
	 */
	held(
		session: SessionId,
		focus?: IntentFocus,
		held?: AgentStart["held"],
	): AskedAgent | undefined {
		const holder = this.#ports.holder(session);
		if (holder === undefined) return undefined;
		const { id } = holder;
		const again =
			holder.failure === undefined
				? Promise.resolve()
				: this.#ports.tryAgain(id);
		const shown: Promise<IntentOutcome> =
			focus === "none"
				? Promise.resolve({
						kind: "noop",
						snapshot: this.#ports.coordinator.model.snapshot(),
					})
				: this.#ports.dispatch(
						goTo({ kind: "agent", agentId: id }),
						() => undefined,
					);
		const started = Promise.all([shown, again]).then(([outcome]) => outcome);
		started.catch(() => undefined);
		if (held !== undefined)
			sayStartWaits(this.#ports.questions, id, started, held);
		return { id, started };
	}

	/**
	 * Answered with its id once it is in the model, which is before anything of
	 * it has started. A start refused outright (no such profile) makes no
	 * Agent, and this rejects.
	 *
	 * On a session an open Agent is on, it is that one (`held`), but where a
	 * place was named for its pane: an Agent is in one pane.
	 */
	async ask(
		start: AskForAgent,
		context?: SessionContext,
		/** More to keep by its id before its launch asks for it. */
		asked: (id: AgentId) => void = () => undefined,
		held?: AgentStart["held"],
	): Promise<AskedAgent> {
		if (start.resume !== undefined) {
			const holder = this.#ports.holder(start.resume);
			if (holder !== undefined && start.place !== undefined) {
				const name = holder.name;
				throw new Refusal(
					sessionHeldWords(start.resume, { id: holder.id, name }),
					`この会話は「${name}」で開いているため、もう 1 つは始めませんでした。`,
				);
			}
			const there = this.held(start.resume, start.focus, held);
			if (there !== undefined) return there;
		}
		let id: AgentId | undefined;
		const started = this.#ports.dispatch(
			{ kind: "create_agent", ...start },
			(operation) => {
				id = this.#ports.coordinator.agentOf(operation);
				if (id === undefined) return;
				for (const known of [...this.#contexts.keys()])
					if (this.#ports.coordinator.model.agent(known)?.launch === undefined)
						this.#contexts.delete(known);
				if (context !== undefined) this.#contexts.set(id, context);
				asked(id);
			},
		);
		started.catch(() => undefined);
		if (
			id === undefined ||
			this.#ports.coordinator.model.agent(id) === undefined
		) {
			await started;
			throw new Refusal(
				"始めようとしたエージェントが DevHub に残っていないため、始められませんでした。もう一度始めてください。",
			);
		}
		if (held !== undefined)
			sayStartWaits(this.#ports.questions, id, started, held);
		return { id, started };
	}

	contextOf(agentId: AgentId): SessionContext | undefined {
		return this.#contexts.get(agentId);
	}

	/**
	 * Start an Agent as `agent new` names it, without selecting it: its id once it
	 * has started. `place` undefined: a tab of its own.
	 */
	async start(
		workspaceId: WorkspaceId,
		start: AgentStartOn,
		place: PanePlace | undefined,
		context?: SessionContext,
		asked?: (id: AgentId) => void,
	): Promise<AgentId> {
		const agent = await this.ask(
			{
				workspaceId: openWorkspace(this.#ports.coordinator.model, workspaceId)
					.id,
				profileId: agentProfileId(start.profile),
				focus: "none",
				...(start.model === undefined
					? {}
					: { model: { name: start.model, chosen: true } }),
				...(start.name === undefined ? {} : { name: start.name }),
				...(start.resume === undefined ? {} : { resume: start.resume }),
				...(start.meta === undefined ? {} : { meta: start.meta }),
				...(place === undefined ? {} : { place }),
			},
			context,
			asked,
			start.held,
		);
		await agent.started;
		return agent.id;
	}

	awaitingTrust(): readonly StartAwaitingTrust[] {
		return this.#ports.coordinator.model.workspaces.flatMap((workspace) =>
			workspace.agents
				.filter(
					(agent) =>
						agent.launch?.kind === "under_way" &&
						this.#ports.waitsForTrust(agent.id),
				)
				.map((agent) => ({
					agent,
					workspace,
					task: this.#contexts.get(agent.id)?.task,
				})),
		);
	}
}
