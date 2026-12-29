/**
 * The Orchestrator row's メインリーダーを再起動 and
 * メインリーダーをクリーン再起動, and the command line's commands of the same
 * names (`orchestrator_restart`, `orchestrator_clean_restart`).
 *
 * Both first stop the leader turns at work and put their deliveries back in the
 * queue (`ForkPool.requeueRunning`): no ladder, no failure, nothing lost and
 * nothing sent twice — each goes again, once, from the restarted
 * orchestrator.
 *
 * - **Restart** is Restart Session on the orchestrator agent
 *   (`restart_agent`, as `orchestrator restart` and the agent menu): its CLI
 *   started again with `--resume <its session>`, the same conversation.
 * - **Clean restart** asks first, since the conversation is not kept; then
 *   its close, and a new one started as the window's Start does
 *   (`OrchestratorHome.start`: `devhub.init` delivered, as on a first start). What
 *   waited for a leader turn is kept across the gap (`carryAcrossRestart`). The
 *   plan, tasks, escalations and gates are DevHub's, not the
 *   session's, and are not touched.
 */

import { standing } from "../standing.js";
import { type AgentId } from "../../model/ids.js";
import { Refusal } from "../../model/refusal.js";

export interface OrchestratorRestartPorts {
	/** The orchestrator agent running now. */
	readonly agentId: () => AgentId | undefined;
	/** `LeaderTurns.requeueLeaderTurns`. */
	readonly requeueLeaderTurns: () => number;
	/** `LeaderTurns.carryAcrossRestart`. */
	readonly carryAcrossRestart: () => void;
	/** The person's yes to discarding the conversation. */
	readonly confirmClean: () => Promise<boolean>;
	/** Restart Session on the agent: its CLI again, on its session. */
	readonly restartSession: (agentId: AgentId) => Promise<void>;
	/** Close it. */
	readonly stop: (agentId: AgentId) => Promise<void>;
	/** Start an orchestrator afresh (init delivered). Its agent id. */
	readonly start: () => Promise<AgentId>;
}

export type OrchestratorRestartOutcome =
	| {
			readonly kind: "restarted";
			readonly agentId: AgentId;
			readonly requeued: number;
	  }
	| {
			readonly kind: "clean-restarted";
			readonly agentId: AgentId;
			readonly was: AgentId;
			readonly requeued: number;
	  }
	| { readonly kind: "declined" };

export class NoOrchestratorToRestart extends Refusal {
	constructor() {
		super("動いているリーダーがいないため、起動し直すものがありません。");
		this.name = "NoOrchestratorToRestart";
	}
}

export async function restartOrchestrator(
	clean: boolean,
	ports: OrchestratorRestartPorts,
): Promise<OrchestratorRestartOutcome> {
	const was = ports.agentId();
	if (was === undefined) throw new NoOrchestratorToRestart();
	// The person's yes is to discarding that one's conversation.
	const same = standing(() => {
		if (ports.agentId() !== was)
			throw new Refusal(
				"確認しているあいだに、メインリーダーは閉じられたか、別のものに替わりました。何もしていません。まだ必要なら、もう一度選んでください。",
			);
	});
	if (!clean) {
		const requeued = ports.requeueLeaderTurns();
		await ports.restartSession(was);
		return { kind: "restarted", agentId: was, requeued };
	}
	if (!same.after(await ports.confirmClean())) return { kind: "declined" };
	const requeued = ports.requeueLeaderTurns();
	ports.carryAcrossRestart();
	await ports.stop(was);
	const agentId = await ports.start();
	return { kind: "clean-restarted", agentId, was, requeued };
}
