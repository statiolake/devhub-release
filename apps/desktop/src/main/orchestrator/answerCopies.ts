import type { OrchestratorLoop } from "./orchestratorLoop.js";
import type { TaskId, EscalationId } from "../../model/ids.js";
import type {
	Escalation,
	LeaderCopy,
	PersonWords,
} from "../../model/escalations.js";
import { NetworkWatch } from "./networkWatch.js";
import type { TaskStore } from "./taskStore.js";
import { leaderCopyText } from "./eventWords.js";
import { injected } from "../../model/injectedTexts.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";

const NOT_READ = "(読めなかった)";

export interface AnswerCopiesPorts
	extends Pick<OrchestratorLoop, "now" | "leader"> {
	readonly host: Pick<OrchestratorServicePorts, "log">;
	readonly store: Pick<
		TaskStore,
		| "escalationMark"
		| "escalationNumber"
		| "taskNumber"
		| "closed"
		| "escalation"
		| "escalations"
		| "setLeaderCopy"
		| "setLeaderTold"
	>;
	readonly network: NetworkWatch;
	readonly memory: LeaderMemory;
}

/**
 * The main leader's copy of the person's answers (`docs/orchestrator.md`, "What
 * reaches the main leader").
 */
export class AnswerCopies {
	constructor(private readonly ports: AnswerCopiesPorts) {}

	/**
	 * The main leader told the master's answer to escalation `id`: the one thing
	 * DevHub writes into its context on its own. Owed until delivered
	 * (`sendOwedCopies`).
	 */
	tellAnswered(
		id: EscalationId,
		taskId: TaskId,
		pieces: readonly PersonWords[],
		who: string,
	): void {
		if (this.ports.leader() === undefined) return;
		const copy: LeaderCopy = { who, words: pieces };
		const store = this.ports.store;
		if (this.#leaderTold(id) !== undefined) {
			this.ports.host.log(
				`[devhub] ${this.ports.store.escalationMark(id)}: the main leader has the answer already: no copy again`,
			);
			return;
		}
		if (store.escalation(id) === undefined) {
			// Answered, it left the store for the archive already: delivered
			// from there, with nowhere to keep it owed — the log says so.
			this.ports.host.log(
				`[devhub] ${this.ports.store.escalationMark(id)}: the answer's copy for the main leader is not kept owed: the escalation is in the archive`,
			);
			this.#sendLeaderCopy(id, copy, taskId);
			return;
		}
		// Recorded (the latest carrier's), then sent: an answer delivered
		// again (a restart, a new main leader) while its copy is owed is one
		// copy, never two.
		store.setLeaderCopy(id, copy);
		this.#sendLeaderCopy(id, copy);
	}

	/** From the store, else from its record in the archive. Undefined: not yet. */
	#leaderTold(id: EscalationId): number | undefined {
		return this.#escalation(id)?.leaderTold;
	}

	/** Open or closed; one whose record does not read is not there. */
	#escalation(id: EscalationId): Escalation | undefined {
		const store = this.ports.store;
		const open = store.escalation(id);
		if (open !== undefined) return open;
		const closed = store.closed({ kind: "escalation", id });
		return closed?.was;
	}

	/**
	 * The main leader carries the answer itself: no copy goes to it, and one owed
	 * is dropped.
	 */
	leaderHasAnswer(id: EscalationId): void {
		const store = this.ports.store;
		const found = store.escalation(id);
		if (found === undefined || !store.setLeaderTold(id, this.ports.now()))
			return;
		this.ports.host.log(
			`[devhub] ${this.ports.store.escalationMark(id)}: the main leader carries the answer itself: no copy${found.leaderCopy === undefined ? "" : " (the owed one dropped)"}`,
		);
	}

	/** What a restart cut off, or what waited for a main leader. Each pass. */
	sendOwedCopies(): void {
		if (this.ports.leader() === undefined || this.ports.network.away) return;
		for (const one of this.ports.store.escalations())
			if (one.leaderCopy !== undefined)
				this.#sendLeaderCopy(one.id, one.leaderCopy);
	}

	/**
	 * With no summary by the screener, the log alone says why. The main leader
	 * gone: it stays owed, for the next one.
	 */
	#sendLeaderCopy(id: EscalationId, copy: LeaderCopy, taskId?: TaskId): void {
		const store = this.ports.store;
		// Owed, it is in the store; one delivered from the archive is read there.
		const escalation = this.#escalation(id);
		const router = this.ports.leader();
		const owedNow = store.escalation(id)?.leaderCopy;
		if (router === undefined) {
			this.ports.host.log(
				`[devhub] ${this.ports.store.escalationMark(id)}: no main leader to take the answer's copy${owedNow === undefined ? "" : ": kept owed for the next one"}`,
			);
			return;
		}
		const sent = owedNow ?? copy;
		const number = store.escalationNumber(id);
		if (number === undefined) return;
		const about = escalation?.taskId ?? taskId;
		const task = String((about && store.taskNumber(about)) ?? "?");
		const why =
			escalation === undefined
				? "エスカレーションを読めなかった"
				: escalation.summary !== undefined
					? undefined
					: escalation.screener === undefined
						? "スクリーナーを通っていない"
						: escalation.screener.verdict === "failed"
							? `スクリーナーが判定できなかった: ${escalation.screener.reason.message}`
							: "スクリーナーの要約が記録にない";
		if (why !== undefined)
			this.ports.host.log(
				`[devhub] ${this.ports.store.escalationMark(id)}: no summary for the main leader (${why}): the escalation's own title and body go in its place`,
			);
		const head =
			why === undefined
				? injected("answered_summary", {
						ID: String(number),
						TASK: task,
						SUMMARY: escalation?.summary ?? "",
						WHO: sent.who,
					})
				: injected("answered_unsummarized", {
						ID: String(number),
						TASK: task,
						WHO: sent.who,
						TITLE: escalation?.title ?? NOT_READ,
						BODY: escalation?.question.markdown ?? NOT_READ,
					});
		if (store.escalation(id) !== undefined)
			store.setLeaderTold(id, this.ports.now());
		this.ports.memory.deliver(router, {
			text: leaderCopyText(number, head, sent.words),
		});
	}
}
