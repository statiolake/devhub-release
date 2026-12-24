/**
 * The forks of the orchestrator's session (`orchestrator/forks.ts`): how one
 * is started for a delivery, its turn read and its row closed, and which
 * Agents are one. When to fork, and what becomes of a turn, is the pool's
 * (`ForkPool`), which is given `forService`.
 *
 * A fork is one of DevHub's own sessions (`orchestrator/ownSessions.ts`), as
 * its one-shot steps are; closing those is the controller's.
 */

import { openAgent } from "./openNamed.js";
import type { SessionContext } from "../orchestrator/sessionContext.js";
import {
	agentProfileId,
	agentId as parseAgentId,
	type AgentId,
	type SessionId,
} from "../../model/ids.js";
import type { Agent } from "../../model/agent.js";
import type { UserIntent } from "../../model/intents.js";
import type { ProfileUsability } from "./profileUsability.js";
import type { AskedAgent, AskForAgent } from "./askedAgent.js";
import type { AppModel } from "../../model/appModel.js";
import type { Config } from "../../model/config.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import type { AgentWiring } from "./agentWiring.js";
import type { OrchestratorService } from "../orchestrator/orchestratorService.js";
import { startOwnSession } from "../orchestrator/ownSessions.js";
import { ownSessionMeta } from "../../model/ownSessions.js";
import { NoRouterSession, PurposesExhausted } from "../orchestrator/forks.js";
import { forkActivity, forkTurnOf } from "../orchestrator/forkTurn.js";
import { deliveryArgs, forksSession } from "../orchestrator/forkSession.js";
import { isGateCheck } from "../orchestrator/forkDelivery.js";
import { localRuntime } from "../runtime/registry.js";
import { claudeSessionPresent } from "../agent/conversation/claude/sessions.js";
import { PURPOSES, type Purpose } from "../../model/orchestratorPurposes.js";
import { withPermissionGrant } from "../../model/orchestratorPermissions.js";
import { Refusal } from "../../model/refusal.js";

export interface OrchestratorForksPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly config: () => Config;
	/** The Agents' conversations and what is queued for them; refused in words while DevHub starts. */
	readonly agents: () => Pick<AgentWiring, "conversations" | "adapter">;
	readonly askForAgent: (
		start: AskForAgent,
		context: SessionContext | undefined,
		/** Told its id before it is launched. */
		asked: (id: AgentId) => void,
	) => Promise<AskedAgent>;
	readonly dispatch: (intent: UserIntent) => Promise<unknown>;
	readonly configuredProfile: (
		profileId: string,
	) => ConfiguredAgentProfile | undefined;
	readonly profileUsability: Pick<
		ProfileUsability,
		"refreshProfileUsability" | "pickPurpose"
	>;
	/** The model an Agent's session runs on, when its launch says one. */
	readonly modelOf: (agent: Agent) => string | undefined;
	/** A call holds this session of DevHub's own: it is not reaped. */
	readonly hold: (agentId: AgentId) => void;
	/** Close a session of DevHub's own; its end is `OrchestratorForks.forget`. */
	readonly close: (agentId: AgentId) => void;
}

export class OrchestratorForks {
	readonly #ports: OrchestratorForksPorts;
	/** The fork agents DevHub made, while their rows are open. */
	readonly #ids = new Set<AgentId>();
	/**
	 * The fresh sessions DevHub started (the gate checkers):
	 * their charter is their role's, not the `fork` one.
	 */
	readonly #fresh = new Map<AgentId, "gate">();
	/** Each fork's source: the orchestrator's session it was made from. */
	readonly #sources = new Map<AgentId, string>();

	constructor(ports: OrchestratorForksPorts) {
		this.#ports = ports;
	}

	/** Whether `agentId` is (or is being started as) a fork of the orchestrator. */
	isFork(agentId: AgentId): boolean {
		return this.#ids.has(agentId);
	}

	/** The charter role of `agentId` when it is (or is being started as) a fresh session. */
	freshRole(agentId: AgentId): "gate" | undefined {
		return this.#fresh.get(agentId);
	}

	/** The session the orchestrator agent runs now, as its conversation says it. */
	async #session(agentId: AgentId): Promise<SessionId> {
		const agent = openAgent(this.#ports.model(), agentId);
		const { transcript } = await (
			await this.#ports.agents().conversations.of(agent.id)
		).snapshot();
		const session = transcript.session.sessionId;
		// A launch: the CLI names its session once it is sent something.
		if (session === undefined)
			throw new NoRouterSession("リーダーにはまだセッションがありません");
		return session;
	}

	/** How the service forks the orchestrator's session for a delivery. */
	forService(): NonNullable<
		ConstructorParameters<typeof OrchestratorService>[0]["forks"]
	> {
		return {
			problem: (agentId) => {
				const agent = this.#ports.model().agent(parseAgentId(agentId));
				if (agent === undefined)
					return "リーダーのエージェントが開いていません";
				if (agent.profile.kind !== "claude")
					return `${agent.profile.kind} のリーダーには DevHub が fork できるセッションがありません (fork できるのは Claude の --fork-session だけです)`;
				const workspace = this.#ports.model().workspaceForAgent(agent.id);
				if (workspace?.location.kind !== "local")
					return "リーダーはこのマシンで動いていません";
				return undefined;
			},
			start: (request) => {
				// A fork's first message carries the person's
				// grant (`orchestratorPermissions.ts`).
				return this.#start({
					...request,
					text: withPermissionGrant(
						request.text,
						this.#ports.config().orchestrator.permissions,
					),
				});
			},
			finished: async (forkId) => {
				const { transcript } = await (
					await this.#ports.agents().conversations.of(parseAgentId(forkId))
				).snapshot();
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
			// The fork's own turn, as its row says it: the call it runs, else its
			// last line.
			activity: async (forkId) => {
				const { transcript } = await (
					await this.#ports.agents().conversations.of(parseAgentId(forkId))
				).snapshot();
				return forkActivity(transcript.entries);
			},
			close: (forkId) => {
				this.#ports.close(forkId);
			},
		};
	}

	/**
	 * A GUI agent in the orchestrator's Workspace, on its profile and model,
	 * forking its session (`forkArgs`): labelled, with `text` queued as its
	 * first message. Its id.
	 */
	async #start(request: {
		readonly orchestratorId: AgentId;
		readonly label: string;
		readonly text: string;
		/** The person's pictures the delivery carries: the first message's image blocks. */
		readonly pictures: readonly string[];
		/** The purpose it runs on (`deliveryPurpose`: `gate_checker`); absent: the orchestrator's own. */
		readonly purpose?: string;
		/** What its session is for (`DEVHUB_CONTEXT`). */
		readonly context?: SessionContext | undefined;
	}): Promise<AgentId> {
		const orchestrator = openAgent(this.#ports.model(), request.orchestratorId);
		const workspace = this.#ports.model().workspaceForAgent(orchestrator.id);
		if (workspace === undefined)
			throw new Refusal("リーダーのワークスペースが開いていません");
		// A purpose's profile brings its own kind, model, effort and env; the
		// orchestrator's own launch, `[orchestrator] model` / `effort`.
		// Picked now, at this start: a running handler is never moved.
		let picked: ConfiguredAgentProfile | undefined;
		if (
			request.purpose !== undefined &&
			PURPOSES.includes(request.purpose as Purpose)
		) {
			await this.#ports.profileUsability.refreshProfileUsability();
			const pick = this.#ports.profileUsability.pickPurpose(
				request.purpose as Purpose,
			);
			if (pick.kind === "exhausted") {
				throw new PurposesExhausted(
					`no profile of ${request.purpose} (or its fallbacks) is usable: ${pick.skipped.map((one) => `${one.profile} (${one.unusable.reason.message})`).join(", ")}`,
					pick.until,
					pick.skipped,
				);
			}
			if (pick.kind === "profile")
				picked = this.#ports.configuredProfile(pick.profile);
		}
		// A gate check is a fresh, short session on its own profile (any
		// kind); every other delivery forks the router on its own model.
		const fresh = isGateCheck(request.purpose) ? ("gate" as const) : undefined;
		const gate = fresh !== undefined;
		const profileId =
			picked === undefined
				? orchestrator.profile.id
				: agentProfileId(picked.id);
		if (profileId === undefined)
			throw new Refusal("リーダーはプロファイルから始めていません");
		// A fork resumes the router's session.
		const session = gate ? undefined : await this.#session(orchestrator.id);
		if (
			session !== undefined &&
			orchestrator.profile.kind === "claude" &&
			!(await claudeSessionPresent(
				localRuntime(),
				orchestrator.profile,
				workspace.root,
				session,
			))
		)
			throw new NoRouterSession(
				`リーダーのセッション ${session} のファイルが Claude にありません`,
			);
		// A purpose's profile: its own arguments say its model and effort.
		// Else `[orchestrator] model` / `effort` (the router's own), else the
		// model the router runs on.
		const model =
			picked !== undefined
				? undefined
				: (this.#ports.config().orchestrator.model ??
					this.#ports.modelOf(orchestrator));
		const args =
			session === undefined
				? []
				: deliveryArgs(
						session,
						picked !== undefined
							? undefined
							: this.#ports.config().orchestrator.effort,
						orchestrator.profile.kind === "codex" ? "codex" : "claude",
					);
		if (session !== undefined && !forksSession(args))
			throw new Refusal(
				"fork の引数がリーダー自身のセッションを再開してしまいます",
			);
		return startOwnSession({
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
						if (session !== undefined) this.#sources.set(forkId, session);
					},
				),
			hold: (forkId) => this.#ports.hold(forkId),
			close: (forkId) => {
				this.#ports.close(forkId);
			},
			setup: async (forkId) => {
				const id = parseAgentId(forkId);
				await this.#ports.dispatch({
					type: "rename_agent",
					agentId: id,
					name: request.label,
				});
				this.#ports.agents().adapter.queueInjection({
					agentId: id,
					text: request.text,
					origin: "orchestrator",
					pictures: request.pictures,
				});
			},
		});
	}

	/** `agentId` has gone: nothing is kept about it as a fork. */
	forget(agentId: AgentId): void {
		this.#ids.delete(agentId);
		this.#sources.delete(agentId);
		this.#fresh.delete(agentId);
	}
}
