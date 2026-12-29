/**
 * What the model asks to be done to an Agent (`model/coordinator.ts`): its
 * profile resolved, its CLI started, stopped and started again, and its machine
 * asked how it is; and why one of these did not happen, said where its subject
 * is.
 */

import { RETRIED_AFTER_SIGNUP } from "./operations.js";
import {
	HOST_NOT_REPLACED_ADVICE,
	hostNotReplacedSummary,
} from "../../model/agentFailureWords.js";
import type { AppCoordinator, EffectOf } from "../../model/coordinator.js";
import type { AgentReconciliation } from "../../model/agent.js";
import type { AgentLaunchResult, OperationToken } from "../../model/intents.js";
import {
	failureStack,
	failureLine,
	NamedFailure,
	reasonOf,
} from "../../model/failure.js";
import type { MachineId } from "../../model/machineId.js";
import { ConversationStopped } from "../agent/conversation/failures.js";
import { HostLinkFailure } from "../agent/conversation/hostFailure.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import {
	agentSubject,
	portRefusal,
	refusalWire,
	type OperationRefusal,
	type RefusedOperation,
} from "./agentFailure.js";
import type { AgentProfiles } from "./agentProfiles.js";
import type { FailureAnswers } from "./failureAnswers.js";
import { toDomainProfile } from "./domainProfile.js";
import type { LateServices } from "./lateServices.js";
import type { MachineReach } from "./machineReach.js";
import type { MachineRounds } from "./machineRounds.js";
import { noticeOf, type Notices } from "./notices.js";
import type { Operations } from "./operations.js";
import type { RecentlyClosed } from "./recentlyClosed.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { machineOfAgent } from "./workspaceMachines.js";
import type { WorkspaceOpenings } from "./workspaceOpenings.js";
import { AgentNotOpen, WorkspaceNotOpen } from "../../model/notOpen.js";
import { bothRead } from "../../model/refusal.js";

export interface AgentEffectsPorts {
	readonly coordinator: Pick<AppCoordinator, "model" | "launchAnswered">;
	readonly operations: Pick<Operations, "accept" | "settle" | "dispatchOwn">;
	readonly services: LateServices;
	readonly notices: Notices;
	readonly profiles: Pick<AgentProfiles, "forLaunch">;
	readonly openings: Pick<WorkspaceOpenings, "launchPlace">;
	readonly recentlyClosed: RecentlyClosed;
	readonly rounds: Pick<MachineRounds, "reconcile">;
	readonly machines: Pick<MachineReach, "answered" | "failed">;
	readonly answers: Pick<FailureAnswers, "startAgain">;
	readonly secrets: Pick<SecretsWiring, "desk">;
	/** The model saved, its failure said. */
	readonly save: () => void;
	/** The projection again, for a failure the model now holds. */
	readonly publishSnapshot: () => void;
}

/** Each effect on an Agent, carried out and answered to the model. */
export class AgentEffects {
	readonly #ports: AgentEffectsPorts;

	constructor(ports: AgentEffectsPorts) {
		this.#ports = ports;
	}

	/**
	 * The profile an Agent is launched with, as the settings have it: answered
	 * at once, so the Agent is on screen at once. Its command is looked up by
	 * its launch, on the Workspace's machine (`locateProfile`, in the PATH
	 * DevHub resolves its own runtimes in), and the Agent is started from the
	 * absolute path that lookup returns: a name that resolves to nothing is
	 * said out loud rather than becoming a session that dies on `exec`.
	 *
	 * Every refusal here is this launch's, carried by the completion as a
	 * result like a launch's own: the Workspace is not marked, so a profile
	 * whose program is missing does not take the Workspace's other launches
	 * down with it, and the request reads it as the profile's failure.
	 */
	resolveProfile(effect: EffectOf<"resolve_agent_profile">): void {
		const { token, workspaceId, profileId, extraArgs, resume, model } = effect;
		const configured = this.#ports.profiles.forLaunch(
			profileId,
			extraArgs,
			resume,
			model,
		);
		this.#ports.operations.accept({
			type: "profile_resolution_completed",
			token,
			workspaceId,
			result:
				configured.kind === "failed"
					? configured
					: {
							kind: "resolved",
							profile: toDomainProfile(
								configured.profile,
								configured.chosenModel,
							),
						},
		});
	}

	/** Its CLI started. Kept from its ask: it is there after a restart, started or not. */
	async launch(effect: EffectOf<"launch_agent">): Promise<void> {
		noteMainActivity("agent launch");
		this.#ports.save();
		const { token, workspaceId, agentId } = effect;
		const { adapter } = this.#ports.services.agents;
		const workspace = this.#ports.coordinator.model.workspace(workspaceId);
		const result: AgentLaunchResult = !workspace
			? {
					kind: "failed",
					code: "workspace_unavailable",
					reason: reasonOf(
						new WorkspaceNotOpen(workspaceId, { of: "このエージェント" }),
					),
				}
			: await adapter.launch(
					workspaceId,
					agentId,
					effect.profile,
					this.#ports.openings.launchPlace(workspaceId),
					{
						step: (step) =>
							void this.#ports.operations.dispatchOwn({
								type: "agent_launch_step",
								agentId,
								step,
							}),
						held: () => {
							this.#ports.operations.settle(
								token.operationId,
								this.#ports.coordinator.launchAnswered(agentId),
							);
							// Its pane says the sign-in, and where to make it.
							const machine = machineOfAgent(
								this.#ports.coordinator.model,
								agentId,
							);
							if (machine !== undefined)
								void this.#ports.rounds.reconcile(machine);
						},
					},
				);
		this.#ports.operations.accept({
			type: "agent_launch_completed",
			token,
			agentId,
			result,
		});
		// Registered, the Agent that waits for it is started again: not the
		// request, which would make another (`Operations.onceRegistered`).
		const failed = () =>
			this.#ports.coordinator.model.agent(agentId)?.launch?.kind === "failed";
		if (result.kind === "failed" && result.secret !== undefined && failed())
			this.#ports.secrets.desk.then(result.secret, () => {
				if (failed())
					void this.#ports.answers
						.startAgain(agentId)
						.catch(this.#ports.notices.sayFailure(RETRIED_AFTER_SIGNUP));
			});
	}

	async close({ token, agentId }: EffectOf<"close_agent">): Promise<void> {
		const { adapter } = this.#ports.services.agents;
		// What reopening one the person closed needs (`model/recentlyClosed.ts`),
		// read while its CLI is still there to say which session it is in. One
		// that has not started has no session to go on with, and one the model
		// no longer has was not the person's to close.
		const agent = this.#ports.coordinator.model.agent(agentId);
		const closed =
			agent !== undefined && agent.launch === undefined
				? await this.#ports.recentlyClosed.closedAgentEntry(agentId)
				: undefined;
		const result = await adapter.close(agentId);
		// Before the completion, whose persist writes it down with the rest.
		if (closed !== undefined && result.kind === "closed") {
			this.#ports.recentlyClosed.rememberClosedEntry(closed);
		}
		this.#ports.operations.accept({
			type: "agent_close_completed",
			token,
			agentId,
			result,
		});
	}

	/**
	 * Start what an Agent runs again (`AgentWiring.restart`): done once the new
	 * CLI is ready. The conversation's refusal or failure, and a host that could not
	 * start it again, are the person's news, drawn once, with the Agent's name,
	 * and answered to whoever asked: here, unless it is said already, by the
	 * conversation that shows it (`AppError.reported`) or where no host
	 * could be started in its place (`not_replaced`). Anything else is DevHub's own trouble and goes to the root.
	 *
	 * The profile it is switched to is the account it runs on: an account it
	 * was moved to under the old one is not carried over.
	 */
	async restart({
		token,
		agentId,
		switchesProfile,
	}: EffectOf<"restart_agent">): Promise<void> {
		if (switchesProfile === true)
			this.#ports.services.billing.claudeAccounts.forget(agentId);
		const wiring = this.#ports.services.agents;
		try {
			await wiring.restart(agentId);
		} catch (error: unknown) {
			// A host that could not start it again in place: what happened and
			// what to do in the person's words, the host's own in the journal
			// and 「詳細をコピー」.
			const unreplaced =
				error instanceof HostLinkFailure && error.code === "not_replaced";
			const failure =
				error instanceof HostLinkFailure
					? new ConversationStopped(
							unreplaced
								? error.message
								: `DevHub は CLI を起動し直せませんでした。${HOST_NOT_REPLACED_ADVICE}`,
						).wire
					: error instanceof NamedFailure
						? error.wire
						: undefined;
			if (failure === undefined) throw error;
			const said =
				unreplaced || failure.reported === true
					? undefined
					: this.#ports.notices.report({
							...noticeOf(failure),
							summary: hostNotReplacedSummary(
								this.#ports.coordinator.model.agentLabelIfOpen(agentId) ??
									"エージェント",
							),
							...(error instanceof HostLinkFailure
								? {
										detail: HOST_NOT_REPLACED_ADVICE,
										technical: error.message,
									}
								: { detail: failureLine(failure) }),
						});
			this.#ports.operations.accept(
				{ type: "operation_failed", token, failure },
				said,
			);
			return;
		}
		this.#ports.operations.accept({
			type: "agent_restart_completed",
			token,
			agentId,
		});
	}

	async reconcile(
		effect: EffectOf<"reconcile_agent" | "reconcile_agents">,
	): Promise<void> {
		const { token } = effect;
		const agentId =
			effect.kind === "reconcile_agent" ? effect.agentId : undefined;
		const { adapter } = this.#ports.services.agents;
		// One Agent's round is about the machine that Agent is on; a whole
		// machine's round says which in the effect. Neither is a search: an
		// Agent whose Workspace has gone has no machine, and it has no session
		// to ask about either, so the round is over before it starts.
		let asked: MachineId;
		if (effect.kind === "reconcile_agents") asked = effect.machine;
		else {
			const machine = machineOfAgent(
				this.#ports.coordinator.model,
				effect.agentId,
			);
			if (machine === undefined) {
				this.#failOperation(
					token,
					agentSubject(effect.agentId, {
						code: "agent_runtime_unavailable",
						reason: reasonOf(new AgentNotOpen(effect.agentId)),
					}),
				);
				return;
			}
			asked = machine;
		}
		let reconciliation: AgentReconciliation;
		try {
			reconciliation = await adapter.reconcile(asked, agentId);
		} catch (error) {
			// A provider that would not answer is a failure of the Agent port, and
			// the model has to be told so: an effect nobody completes leaves the
			// operation open until its deadline and reports the deadline instead of
			// the outage. The reason goes to the log; the page is told which port
			// failed, in that port's own words, by the one path that reports
			// operation failures.
			console.error(failureStack(error));
			this.#failOperation(
				token,
				agentSubject(agentId, portRefusal(error), asked),
			);
			return;
		}
		// Which round asked does not matter: its Agents can be read. When that
		// takes a notice down is `MachineReach`'s to say.
		this.#ports.machines.answered(asked);
		noteMainActivity(`agent round on ${asked}`);
		if (agentId === undefined) {
			this.#ports.operations.accept({
				type: "agents_reconciled",
				token,
				reconciliation,
			});
			return;
		}
		if (reconciliation.exited.includes(agentId)) {
			this.#ports.operations.accept({ type: "agent_exited", token, agentId });
			return;
		}
		const observation = reconciliation.observations.find(
			(candidate) => candidate.agentId === agentId,
		);
		if (!observation) {
			this.#failOperation(token, {
				subject: "agent",
				id: agentId,
				code: "tmux_command_failed",
				reason: bothRead(
					"エージェントのランタイムは、このエージェントについて何も返しませんでした。",
				),
			});
			return;
		}
		this.#ports.operations.accept({
			type: "agent_status_changed",
			token,
			agentId,
			status: observation.status,
		});
	}

	/**
	 * Refuse an operation, and say why *where its subject is*.
	 *
	 * `operation_failed` is the coordinator's whole vocabulary for "this did
	 * not happen": it consumes the token so nothing is left pending, and it
	 * carries no reason, because the reason is not the model's to know. Sent on
	 * its own it produces a row that quietly never appears — which is how
	 * "I picked Codex and nothing happened" became unanswerable.
	 *
	 * So the two go together, always, through this one call: the reason to a
	 * surface, the token back to the coordinator. A caller that accepts
	 * `operation_failed` directly is a caller that has decided the person does
	 * not need to know, and none of them has.
	 *
	 * **Which surface is the subject's, and the subject is known here.** A
	 * failure about one Agent — its session is gone, the runtime cannot be
	 * reached for it — belongs in that Agent's own pane, where the thing it is
	 * about is on screen; a failure about one workspace belongs in that
	 * workspace's surface. Only a failure with no subject to stand on — the
	 * tmux server unreachable for everything, the control socket, the settings
	 * file — is the application speaking, and only those are app-wide alerts.
	 *
	 * This used to publish `agent_runtime_unavailable` for every refusal there
	 * is, so a missing profile, a closed workspace and a tmux that would not
	 * answer all produced one banner across the whole window, all three
	 * blaming a runtime, none of them naming what they were about.
	 */
	#failOperation(token: OperationToken, failure: OperationRefusal): void {
		const said = this.#reportFailure(failure);
		this.#ports.operations.accept(
			{
				type: "operation_failed",
				token,
				failure: refusalWire(failure),
			},
			said,
		);
	}

	/**
	 * Deliver a failure to its subject's surface. The one router; exhaustive.
	 *
	 * The renderer decides nothing. A page that had to work out whether a
	 * failure was about an Agent would be a second copy of a rule main already
	 * knows the answer to, and the two would disagree the first time a new
	 * raising site forgot one of them.
	 *
	 * Answers with the notice it was drawn as, when it was drawn as one.
	 */
	#reportFailure(failure: RefusedOperation): number | undefined {
		switch (failure.subject) {
			case "agent":
				// Into the Agent's own state, so the pane draws it and the row
				// notes it — and so the next reconcile that reads the Agent
				// retires it, with nothing to dismiss.
				this.#ports.coordinator.model.markAgentFailed(failure.id, {
					code: failure.code,
					...(failure.reason === undefined ? {} : { reason: failure.reason }),
				});
				this.#ports.publishSnapshot();
				return undefined;
			case "workspace":
				this.#ports.coordinator.model.markWorkspaceUnavailable(
					failure.id,
					failure.code,
				);
				this.#ports.publishSnapshot();
				return undefined;
			case "machine":
				this.#ports.machines.failed(failure.id, failure.reason?.shown);
				return undefined;
			case "app":
				return this.#ports.notices.report(noticeOf(refusalWire(failure)));
		}
	}
}
