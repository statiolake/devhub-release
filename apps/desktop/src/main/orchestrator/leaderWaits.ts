import { troubleRef } from "../../model/raised.js";
import { agentCondition, agentMarks } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import { NetworkWatch } from "./networkWatch.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";
import type { Troubles } from "./troubles.js";
import { shortId } from "./eventWords.js";
import {
	BACKGROUND_WAIT_MS,
	BackgroundWaitWatch,
	nudgeMessage,
} from "./backgroundWait.js";
import { agentOf, type KindReadings } from "./conditions.js";
import { ForkPool } from "./forks.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";

export interface LeaderWaitsPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log">;
	readonly network: NetworkWatch;
	/** The orchestrator's agent, while it is on the roster. */
	readonly leader: () => string | undefined;
	readonly forks: ForkPool;
	readonly memory: LeaderMemory;
	readonly troubles: () => Troubles;
}

/**
 * The orchestrator's side waiting on its own background work
 * (`backgroundWait.ts`): told once, then reported, and a leader turn that is
 * over closed.
 */
export class LeaderWaits {
	constructor(private readonly ports: LeaderWaitsPorts) {}

	/** A leader's session waiting on its background work (`Conditions`): raised once it was told not to (`watchBackground`). */
	readonly kinds: KindReadings<"leader_wait"> = {
		leader_wait: {
			sessions: true,
			reads: (condition, agents) =>
				agentOf(condition, agents)?.workStatus === "background",
		},
	};

	readonly #backgroundWait = new BackgroundWaitWatch();

	/**
	 * The orchestrator's side (the router or reviewer, and every running
	 * leader turn) waiting on its own background work (`backgroundWait.ts`),
	 * as a member's wait is (`illegal_wait`): never stopped. Told once; still
	 * waiting, a 困りごと says how (one per session), and a leader turn,
	 * whose turn is over already, is closed as a turn that ended (its slot
	 * freed). Each step logged: never a silent wait.
	 */
	watchBackground(agents: readonly Agent[], now: number): void {
		if (this.ports.network.away) return;
		const ids = new Set([
			...(this.ports.leader() === undefined ? [] : [this.ports.leader()]),
			...this.ports.forks.leaderTurnIds(),
		]);
		const sessions = agents
			.filter((agent) => ids.has(agent.id))
			.map((agent) => ({ id: agent.id, status: agent.workStatus }));
		for (const action of this.#backgroundWait.observe(sessions, now)) {
			const short = shortId(action.id);
			const seconds = Math.round((now - action.since) / 1000);
			if (action.kind === "nudge") {
				this.ports.host.log(
					`[devhub] agent=${short} has waited ${String(seconds)}s on its background work: told not to wait (its work left running)`,
				);
				this.ports.memory.deliver(
					action.id,
					nudgeMessage(Math.round(BACKGROUND_WAIT_MS / 1000)),
				);
				continue;
			}
			const report = this.ports.troubles().raiseByDevhub({
				taskId: 0,
				blocking: false,
				origin: "devhub",
				condition: agentCondition(
					"leader_wait",
					action.id,
					agentMarks(action.id),
				),
				title: "リーダーがバックグラウンドの作業を待っている",
				markdown: [
					`リーダーのセッション ${short} は、待たずに番を終えるよう伝えたあとも、バックグラウンドの作業を ${String(seconds)} 秒待っています。DevHub は作業を止めていません。`,
					"待つ必要があるなら、その理由をこの困りごとに書き足してください (trouble edit)。DevHub の判定が誤りなら、そのまま閉じてください。",
				].join("\n\n"),
			});
			const closed = this.ports.forks.endStalled(action.id);
			this.ports.host.log(
				`[devhub] agent=${short} still waits on its background work ${String(seconds)}s in, after DevHub's nudge: ${report === undefined ? "a report is open already" : `filed ${troubleRef(report.id)}`}; ${closed ? "its fork's turn is over: closed, its slot freed" : "left as it is"}`,
			);
		}
	}

	/** When the next step on a waiting session comes due, if one will. */
	nextAt(): number | undefined {
		return this.#backgroundWait.nextAt();
	}
}
