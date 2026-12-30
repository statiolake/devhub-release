/**
 * 「Orchestrator を再起動」 and 「Orchestrator をクリーン再起動…」
 * (docs/orchestrator.md, "The row and the screen"). Both first put the
 * deliveries of the leader turns at work back in the queue
 * (`ForkPool.requeueRunning`): no ladder, no failure, nothing lost and nothing
 * sent twice. A clean one keeps what waited for a leader turn across the gap
 * (`carryAcrossRestart`).
 */

import { standing } from "../standing.js";
import { type AgentId } from "../../model/ids.js";
import { Refusal } from "../../model/refusal.js";

export interface OrchestratorRestartPorts {
	readonly agentId: () => AgentId | undefined;
	readonly requeueLeaderTurns: () => number;
	readonly carryAcrossRestart: () => void;
	readonly confirmClean: () => Promise<boolean>;
	readonly restartSession: (agentId: AgentId) => Promise<void>;
	readonly stop: (agentId: AgentId) => Promise<void>;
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
