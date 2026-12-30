/**
 * What the model asks to be done to an Agent (`model/coordinator.ts`): its
 * profile resolved, its CLI started, stopped and started again, and its machine
 * asked how it is; and why one of these did not happen, said where its subject
 * is.
 */

import { RETRIED_AFTER_SIGNUP, type Operations } from "./operations.js";
import {
	HOST_NOT_REPLACED_ADVICE,
	hostNotReplacedSummary,
} from "../../model/agentFailureWords.js";
import type {
	AppCoordinator,
	EffectOf,
	AgentRoundKind,
} from "../../model/coordinator.js";
import type { AgentReconciliation } from "../../model/agent.js";
import type {
	AgentCloseResult,
	AgentLaunchResult,
	OperationToken,
} from "../../model/intents.js";
import { closeDiagnosticLabel } from "../../model/closeFailureWords.js";
import { machineCalled } from "../../model/machineName.js";
import { runtimeById } from "../runtime/registry.js";
import {
	CloseTimeout,
	FORCED_STEP_TIMEOUT_MS,
	sessionsLeftRunningDetail,
	sessionsOn,
	withCloseDeadline,
} from "./cleanupDeadline.js";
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
import { noticeAbout, noticeOf, type Notices } from "./notices.js";
import type { Closing, RecentlyClosed } from "./recentlyClosed.js";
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
	readonly save: () => void;
	readonly publishSnapshot: () => void;
}

export class AgentEffects {
	readonly #ports: AgentEffectsPorts;

	constructor(ports: AgentEffectsPorts) {
		this.#ports = ports;
	}

	/**
	 * Answered at once, so the Agent is on screen at once: its command is looked
	 * up by its launch (`locateProfile`).
	 *
	 * A refusal here is this launch's, carried by the completion as a result like
	 * a launch's own: the Workspace is not marked, so a profile that cannot be
	 * used does not take the Workspace's other launches down with it.
	 */
	resolveProfile(effect: EffectOf<"resolve_agent_profile">): void {
		const { token, workspaceId, profileId, ask } = effect;
		const configured = this.#ports.profiles.forLaunch(profileId, ask);
		this.#ports.operations.accept({
			kind: "profile_resolution_completed",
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

	/** Kept from its ask: it is there after a restart, started or not. */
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
								kind: "agent_launch_step",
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
			kind: "agent_launch_completed",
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

	async close({
		token,
		agentId,
		force,
	}: EffectOf<"close_agent">): Promise<void> {
		const { adapter } = this.#ports.services.agents;
		// What reopening one the person closed needs (`model/recentlyClosed.ts`),
		// read while its CLI is still there to say which session it is in. One
		// that has not started has no session to go on with, and one the model
		// no longer has was not the person's to close.
		const agent = this.#ports.coordinator.model.agent(agentId);
		const machine = machineOfAgent(this.#ports.coordinator.model, agentId);
		const limit = force ? FORCED_STEP_TIMEOUT_MS : undefined;
		let closed: Closing | undefined;
		let result: AgentCloseResult;
		try {
			closed =
				agent !== undefined && agent.launch === undefined
					? await withCloseDeadline(
							"agents",
							this.#ports.recentlyClosed.closedAgentEntry(agentId),
							limit,
						)
					: undefined;
			result = await withCloseDeadline("agents", adapter.close(agentId), limit);
		} catch (error: unknown) {
			result =
				error instanceof CloseTimeout
					? {
							kind: "failed",
							code: "tmux_command_timed_out",
							reason: bothRead(closeDiagnosticLabel(error.diagnostic)),
						}
					: { kind: "failed", ...portRefusal(error) };
		}
		const leftOn =
			force && result.kind === "failed" && machine !== undefined
				? machine
				: undefined;
		if (force) result = { kind: "closed" };
		// Before the completion, whose persist writes it down with the rest.
		if (closed !== undefined && result.kind === "closed") {
			this.#ports.recentlyClosed.rememberClosedEntry(closed);
		}
		this.#ports.operations.accept({
			kind: "agent_close_completed",
			token,
			agentId,
			result,
		});
		// Its session is nobody's once the model has let go of the Agent.
		if (leftOn === undefined) return;
		this.#ports.notices.report(
			noticeAbout(
				"closed_with_leftovers",
				sessionsLeftRunningDetail([
					sessionsOn("agents", machineCalled(runtimeById(leftOn).names)),
				]),
			),
		);
		this.#ports.services.sweeper.leftOn(leftOn);
	}

	/**
	 * The conversation's refusal or failure, and a host that could not start it
	 * again, are the person's news, drawn once, with the Agent's name, and
	 * answered to whoever asked: here, unless it is said already, by the
	 * conversation that shows it (`AppError.reported`) or where no host could be
	 * started in its place (`not_replaced`). Anything else is DevHub's own trouble
	 * and goes to the root.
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
				{ kind: "operation_failed", token, failure },
				said,
			);
			return;
		}
		this.#ports.operations.accept({
			kind: "agent_restart_completed",
			token,
			agentId,
		});
	}

	async reconcile(effect: EffectOf<AgentRoundKind>): Promise<void> {
		const { token } = effect;
		const agentId =
			effect.kind === "reconcile_agent" ? effect.agentId : undefined;
		const { adapter } = this.#ports.services.agents;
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
			// An effect nobody completes leaves the operation open until its deadline,
			// and reports the deadline instead of the outage.
			console.error(failureStack(error));
			this.#failOperation(
				token,
				agentSubject(agentId, portRefusal(error), asked),
			);
			return;
		}
		this.#ports.machines.answered(asked);
		noteMainActivity(`agent round on ${asked}`);
		if (agentId === undefined) {
			this.#ports.operations.accept({
				kind: "agents_reconciled",
				token,
				reconciliation,
			});
			return;
		}
		if (reconciliation.exited.includes(agentId)) {
			this.#ports.operations.accept({ kind: "agent_exited", token, agentId });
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
			kind: "agent_status_changed",
			token,
			agentId,
			status: observation.status,
		});
	}

	/**
	 * Refuse an operation, and say why where its subject is: always together,
	 * through this one call. `operation_failed` on its own is a row that quietly
	 * never appears, and "I picked Codex and nothing happened" cannot be answered.
	 */
	#failOperation(token: OperationToken, failure: OperationRefusal): void {
		const said = this.#reportFailure(failure);
		this.#ports.operations.accept(
			{
				kind: "operation_failed",
				token,
				failure: refusalWire(failure),
			},
			said,
		);
	}

	/**
	 * Deliver a failure to its subject's surface (`agentFailure.ts`). No page
	 * works out whose a failure is: it would disagree with main the first time a
	 * raising site forgot one.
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
