/**
 * The forks of the orchestrator's session: how one is started for a delivery,
 * its turn read and its row closed, and which Agents are one. When to fork, and
 * what becomes of a turn, is the pool's (`ForkPool`), which is given
 * `forService`. A fork is one of DevHub's own sessions
 * (`orchestrator/ownSessions.ts`).
 */

import { transcriptOf } from "./agentConversations.js";
import { LEADER_WORKSPACE_CLOSED } from "../orchestrator/quickAnswerer.js";
import { openAgent } from "./openNamed.js";
import { type AgentId, type SessionId } from "../../model/ids.js";
import { rootHere } from "../../model/machineId.js";
import type { ProfileUsability } from "./profileUsability.js";
import type { AskedAgents } from "./askedAgent.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { AgentWiring } from "./agentWiring.js";
import type { OrchestratorService } from "../orchestrator/orchestratorService.js";
import { startOwnSession } from "../orchestrator/ownSessions.js";
import { ownSessionMeta } from "../../model/ownSessions.js";
import {
	NoRouterSession,
	PurposesExhausted,
	type ForkStart,
} from "../orchestrator/forks.js";
import { forkActivity, forkTurnOf } from "../orchestrator/forkTurn.js";
import { deliveryArgs } from "../orchestrator/forkSession.js";
import { forksClaudeSession } from "../agent/conversation/claude/sessionArgs.js";
import { isGateCheck } from "../orchestrator/forkDelivery.js";
import { localRuntime } from "../runtime/registry.js";
import { claudeSessionPresent } from "../agent/conversation/claude/sessions.js";
import { skippedWords } from "../../model/orchestratorPurposes.js";
import { withPermissionGrant } from "../../model/orchestratorPermissions.js";
import { Refusal } from "../../model/refusal.js";
import type { Transcript } from "../../model/conversation.js";
import type { Operations } from "./operations.js";
import type { OwnSessions } from "./ownSessions.js";
import type { SessionMetaKeeper } from "./sessionMetaKeeper.js";

export interface OrchestratorForksPorts {
	readonly model: () => AppModel;
	readonly config: () => Config;
	readonly agents: () => Pick<AgentWiring, "conversations" | "adapter">;
	readonly askForAgent: AskedAgents["ask"];
	readonly dispatch: Operations["dispatch"];
	readonly configuredProfile: AgentProfiles["configured"];
	readonly profileUsability: Pick<
		ProfileUsability,
		"refreshProfileUsability" | "pickPurpose"
	>;
	readonly runsOver: SessionMetaKeeper["runsOver"];
	readonly hold: OwnSessions["hold"];
	/** Its end is `OrchestratorForks.forget`. */
	readonly close: OwnSessions["close"];
}

export class OrchestratorForks {
	readonly #ports: OrchestratorForksPorts;
	/** The fork agents DevHub made, while their rows are open. */
	readonly #ids = new Set<AgentId>();
	/**
	 * The gate checkers, which are sessions of their own: their charter is their
	 * role's, not the `fork` one.
	 */
	readonly #fresh = new Map<AgentId, "gate">();

	/** The orchestrator's session each fork was made from. */
	readonly #sources = new Map<AgentId, SessionId>();

	constructor(ports: OrchestratorForksPorts) {
		this.#ports = ports;
	}

	/** One being started as a fork counts already. */
	isFork(agentId: AgentId): boolean {
		return this.#ids.has(agentId);
	}

	/**
	 * The charter role of `agentId` when it is (or is being started as) a fresh
	 * session.
	 */
	freshRole(agentId: AgentId): "gate" | undefined {
		return this.#fresh.get(agentId);
	}

	async #session(agentId: AgentId): Promise<SessionId> {
		const agent = openAgent(this.#ports.model(), agentId);
		const transcript = await transcriptOf(
			this.#ports.agents().conversations,
			agent.id,
		);
		const sessionId = transcript.session.sessionId;
		// A launch: the CLI names its session once it is sent something.
		if (sessionId === undefined)
			throw new NoRouterSession("リーダーにはまだセッションがありません");
		return sessionId;
	}

	forService(): NonNullable<
		ConstructorParameters<typeof OrchestratorService>[0]["forks"]
	> {
		return {
			problem: (agentId) => {
				const agent = this.#ports.model().agent(agentId);
				if (agent === undefined)
					return "リーダーのエージェントが開いていません";
				if (agent.profile.kind !== "claude")
					return `${agent.profile.kind} のリーダーには DevHub が fork できるセッションがありません (fork できるのは Claude の --fork-session だけです)`;
				if (
					rootHere(this.#ports.model().workspaceForAgent(agent.id)) ===
					undefined
				)
					return "リーダーはこのマシンで動いていません";
				return undefined;
			},
			start: (request) => {
				return this.#start({
					...request,
					text: withPermissionGrant(
						request.text,
						this.#ports.config().orchestrator.permissions,
					),
				});
			},
			finished: async (forkId) => {
				const transcript = await this.#transcriptOf(forkId);
				// A fork never goes on in the session it was made from.
				const source = this.#sources.get(forkId);
				if (
					source !== undefined &&
					transcript.session.sessionId !== undefined &&
					transcript.session.sessionId === source
				)
					throw new Refusal(
						`fork がリーダー自身のセッション ${source} で動きました (その写しではなく)`,
					);
				return forkTurnOf(transcript.entries);
			},
			activity: async (forkId) => {
				return forkActivity((await this.#transcriptOf(forkId)).entries);
			},
			close: (forkId) => {
				this.#ports.close(forkId);
			},
		};
	}

	async #transcriptOf(forkId: AgentId): Promise<Transcript> {
		const conversation = await this.#ports.agents().conversations.of(forkId);
		return (await conversation.snapshot()).transcript;
	}

	/**
	 * A GUI agent in the orchestrator's Workspace, on its profile and model,
	 * forking its session, with the delivery queued as its first message. Its id.
	 */
	async #start(request: ForkStart): Promise<AgentId> {
		const orchestrator = openAgent(this.#ports.model(), request.orchestratorId);
		const workspace = this.#ports.model().workspaceForAgent(orchestrator.id);
		if (workspace === undefined) throw new Refusal(LEADER_WORKSPACE_CLOSED);
		// Picked now, at this start: a running handler is never moved.
		let picked: ConfiguredAgentProfile | undefined;
		if (request.purpose !== undefined) {
			await this.#ports.profileUsability.refreshProfileUsability();
			const pick = this.#ports.profileUsability.pickPurpose(request.purpose);
			if (pick.kind === "exhausted") {
				throw new PurposesExhausted(
					`no profile of ${request.purpose} (or its fallbacks) is usable: ${skippedWords(pick.skipped)}`,
					pick.until,
					pick.skipped,
				);
			}
			if (pick.kind === "profile")
				picked = this.#ports.configuredProfile(pick.profile);
		}
		// A gate check is a session of its own on its own profile (any kind); every
		// other delivery forks the router.
		const fresh = isGateCheck(request.purpose) ? ("gate" as const) : undefined;
		const gate = fresh !== undefined;
		const profileId =
			picked === undefined ? orchestrator.profile.id : picked.id;
		if (profileId === undefined)
			throw new Refusal("リーダーはプロファイルから始めていません");
		const sessionId = gate ? undefined : await this.#session(orchestrator.id);
		if (
			sessionId !== undefined &&
			!(await claudeSessionPresent(
				{ runtime: localRuntime(), profile: orchestrator.profile },
				workspace.root,
				sessionId,
			))
		)
			throw new NoRouterSession(
				`リーダーのセッション ${sessionId} のファイルが Claude にありません`,
			);
		// A purpose's profile says its model and effort in its own arguments. Else
		// `[orchestrator] model` / `effort`, else the model the router runs on.
		const model =
			picked !== undefined
				? undefined
				: (this.#ports.config().orchestrator.model ??
					this.#ports.runsOver(orchestrator).model);
		const args =
			sessionId === undefined
				? []
				: deliveryArgs(
						sessionId,
						picked !== undefined
							? undefined
							: this.#ports.config().orchestrator.effort,
					);
		if (sessionId !== undefined && !forksClaudeSession(args))
			throw new Refusal(
				"fork の引数がリーダー自身のセッションを再開してしまいます",
			);
		return startOwnSession(
			{
				create: () =>
					this.#ports.askForAgent(
						{
							workspaceId: workspace.id,
							profileId,
							extraArgs: args,
							focus: "none",
							meta: ownSessionMeta(
								gate ? "gate_checker" : "delivery",
								orchestrator.id,
							),
							// The orchestrator's setting or its own session's: carried on,
							// not chosen for this fork.
							...(model === undefined
								? {}
								: { model: { name: model, chosen: false } }),
						},
						request.context,
						// Known as a fork before it is launched, which gives it the
						// orchestrator's skill.
						(forkId) => {
							this.#ids.add(forkId);
							if (fresh !== undefined) this.#fresh.set(forkId, fresh);
							if (sessionId !== undefined) this.#sources.set(forkId, sessionId);
						},
					),
				ownSessions: this.#ports,
				dispatch: this.#ports.dispatch,
				queueInjection: (words) =>
					this.#ports.agents().adapter.queueInjection(words),
			},
			{
				name: request.label,
				first: () => ({
					text: request.text,
					origin: "orchestrator",
					pictures: request.pictures,
				}),
			},
		);
	}

	forget(agentId: AgentId): void {
		this.#ids.delete(agentId);
		this.#sources.delete(agentId);
		this.#fresh.delete(agentId);
	}
}
