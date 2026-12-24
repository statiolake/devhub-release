import { shortId } from "../../model/idNames.js";
import { agentCondition, agentMarks } from "../../model/condition.js";
import type { Agent } from "../../model/agent.js";
import type { AgentId } from "../../model/ids.js";
import type { Ledger } from "./ledger.js";
import { NetworkWatch } from "./networkWatch.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";
import { raisedByDevhubWords, type Troubles } from "./troubles.js";
import {
	BACKGROUND_WAIT_MS,
	BackgroundWaitWatch,
	nudgeMessage,
	type WaitTold,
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
	readonly ledger: () => Ledger;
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
	 * by the one rule there is for a wait (`Ledger.waitFound`): never
	 * stopped, told once, then a 困りごと; with it a leader turn,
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
		const { ledger } = this.ports;
		const told = (id: AgentId): WaitTold | undefined => {
			const row = ledger().waitTold(id);
			return row === undefined
				? undefined
				: {
						since: row.at,
						toldAt: row.rungs?.[0]?.at ?? row.at,
						reported: (row.count ?? 1) > 1,
					};
		};
		for (const action of this.#backgroundWait.observe(sessions, now, told)) {
			const { id } = action;
			if (action.kind === "over") {
				ledger().waitOver(id);
				continue;
			}
			const seconds = Math.round((now - action.since) / 1000);
			ledger().waitFound(
				id,
				{
					to: "leader",
					marks: "background",
					text: "BACKGROUND",
					since: action.since,
				},
				{
					tell: () => {
						this.ports.host.log(
							`[devhub] agent=${shortId(id)} has waited ${String(seconds)}s on its background work: told not to wait (its work left running)`,
						);
						this.ports.memory.deliver(
							id,
							nudgeMessage(Math.round(BACKGROUND_WAIT_MS / 1000)),
						);
					},
					report: () => {
						this.#report(id, seconds);
					},
				},
			);
		}
	}

	/** The 困りごと on session `id`, told not to wait and waiting still; a leader turn is closed with it. */
	#report(id: AgentId, seconds: number): void {
		const short = shortId(id);
		const raised = this.ports.troubles().raiseByDevhub({
			taskId: 0,
			blocking: false,
			origin: "devhub",
			condition: agentCondition("leader_wait", id, agentMarks(id)),
			title: "リーダーがバックグラウンドの作業を待っている",
			markdown: [
				`リーダーのセッション ${short} は、待たずに番を終えるよう伝えたあとも、バックグラウンドの作業を ${String(seconds)} 秒待っています。DevHub は作業を止めていません。`,
				"待つ必要があるなら、その理由をこの困りごとに書き足してください (trouble edit)。DevHub の判定が誤りなら、そのまま閉じてください。",
			].join("\n\n"),
		});
		const closed = this.ports.forks.endStalled(id);
		this.ports.host.log(
			`[devhub] agent=${short} still waits on its background work ${String(seconds)}s in, after DevHub told it not to: ${raisedByDevhubWords(raised)}; ${closed ? "its fork's turn is over: closed, its slot freed" : "left as it is"}`,
		);
	}

	/** When the next step on a waiting session comes due (`DuePart`). */
	moments(): readonly number[] {
		return this.#backgroundWait.moments();
	}
}
