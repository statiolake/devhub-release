import type { AgentId } from "../../model/ids.js";
import { escalationRef } from "../../model/raised.js";
import type { TaskId, EscalationId } from "../../model/orchestrationIds.js";
import type { Escalation, LeaderCopy } from "../../model/escalations.js";
import { NetworkWatch } from "./networkWatch.js";
import type { TaskStore } from "./taskStore.js";
import { leaderCopyText } from "./eventWords.js";
import type { PersonWords } from "../../model/escalations.js";
import { injected } from "../../model/injectedTexts.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { LeaderMemory } from "./leaderMemoryKeeper.js";

const NOT_READ = "(読めなかった)";

export interface AnswerCopiesPorts {
	/** What the service was handed. */
	readonly host: Pick<OrchestratorServicePorts, "log">;
	readonly store: Pick<
		TaskStore,
		"closed" | "escalation" | "escalations" | "setLeaderCopy" | "setLeaderTold"
	>;
	readonly network: NetworkWatch;
	readonly memory: LeaderMemory;
	readonly now: () => number;
	/** The main leader, when there is one. */
	readonly leader: () => AgentId | undefined;
}

/**
 * The main leader's copy of the person's answers (`docs/orchestrator.md`,
 * "What reaches the main leader"): each answer reaches it once, and is owed
 * until it does.
 */
export class AnswerCopies {
	constructor(private readonly ports: AnswerCopiesPorts) {}

	/**
	 * The main leader told the master's answer to escalation `id` — the one
	 * thing DevHub writes into its context on its own (docs/orchestrator.md,
	 * "What reaches the main leader"; the forks' reports are gone), in one
	 * message: who acts on the answer (`who`), the screener's summary of the
	 * escalation, made in the same reply as its verdict
	 * (`Escalation.summary`), and below it,
	 * marked as the master's own, their words as they wrote them
	 * (`answerQuote`) — the question is never read without its answer.
	 * Never when the main leader has the
	 * answer already — it carried the delivery itself
	 * (`leaderHasAnswer`), or the copy went before (a restart, the answer
	 * said again to another leader turn): each agent gets the answer once
	 * (`Escalation.leaderTold`). No main
	 * leader: nothing (the answer is on its task).
	 *
	 * **Owed until delivered**: the copy is recorded on the escalation first
	 * (`Escalation.leaderCopy`, in the tasks file), and cleared the moment
	 * it is written to the main leader (`#sendLeaderCopy`, which records
	 * `leaderTold`); one with no main leader to take it is delivered by the
	 * first pass that has one (`sendOwedCopies`).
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
				`[devhub] ${escalationRef(id)}: the main leader has the answer already: no copy again`,
			);
			return;
		}
		if (store.escalation(id) === undefined) {
			// Answered, it left the store for the archive already: delivered
			// from there, with nowhere to keep it owed — the log says so.
			this.ports.host.log(
				`[devhub] ${escalationRef(id)}: the answer's copy for the main leader is not kept owed: the escalation is in the archive`,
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

	/**
	 * When the main leader got the master's answer to escalation `id`
	 * (`Escalation.leaderTold`): from the store, else from its record in
	 * the archive. Undefined: not yet.
	 */
	#leaderTold(id: EscalationId): number | undefined {
		return this.#escalation(id)?.leaderTold;
	}

	/** Escalation `id`, open or closed; one whose record does not read is not there. */
	#escalation(id: EscalationId): Escalation | undefined {
		const store = this.ports.store;
		const open = store.escalation(id);
		if (open !== undefined) return open;
		const closed = store.closed({ kind: "escalation", id });
		return closed?.kind === "escalation" ? closed.was : undefined;
	}

	/**
	 * The main leader carries the answer to escalation `id` itself: it gets
	 * the answer in that delivery, so no copy goes to it — one owed is
	 * dropped, and none is sent later (`Escalation.leaderTold`).
	 */
	leaderHasAnswer(id: EscalationId): void {
		const store = this.ports.store;
		const found = store.escalation(id);
		if (found === undefined || found.leaderTold !== undefined) return;
		store.setLeaderTold(id, this.ports.now());
		this.ports.host.log(
			`[devhub] ${escalationRef(id)}: the main leader carries the answer itself: no copy${found.leaderCopy === undefined ? "" : " (the owed one dropped)"}`,
		);
	}

	/**
	 * Every answer's copy the main leader is still owed (`Escalation.leaderCopy`),
	 * sent: what a restart cut off, or what waited for a main leader. Each
	 * pass; nothing while there is none.
	 */
	sendOwedCopies(): void {
		if (this.ports.leader() === undefined || this.ports.network.away) return;
		for (const one of this.ports.store.escalations())
			if (one.leaderCopy !== undefined)
				this.#sendLeaderCopy(one.id, one.leaderCopy);
	}

	/**
	 * Escalation `id`'s answer copy `copy` written to the main leader of the
	 * moment as one message (`leaderCopyText`), then no longer owed. Its head
	 * is the screener's summary (`Escalation.summary`); with none (no
	 * screener, it failed, a record from before it summarised, not a
	 * member's, the escalation unreadable) the escalation's own title and
	 * body go in its place, with no preface: the log alone says why (the
	 * original is the fuller text; the screener only saves the leader's
	 * context) — never dropped.
	 * The main leader gone: it stays owed, for the next one.
	 */
	#sendLeaderCopy(id: EscalationId, copy: LeaderCopy, taskId?: TaskId): void {
		const store = this.ports.store;
		// Owed, it is in the store; one delivered from the archive is read there.
		const escalation = this.#escalation(id);
		const router = this.ports.leader();
		const owedNow = store.escalation(id)?.leaderCopy;
		if (router === undefined) {
			this.ports.host.log(
				`[devhub] ${escalationRef(id)}: no main leader to take the answer's copy${owedNow === undefined ? "" : ": kept owed for the next one"}`,
			);
			return;
		}
		const sent = owedNow ?? copy;
		const task = String(escalation?.taskId ?? taskId ?? "?");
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
				`[devhub] ${escalationRef(id)}: no summary for the main leader (${why}): the escalation's own title and body go in its place`,
			);
		const about =
			why === undefined
				? injected("answered_summary", {
						ID: String(id),
						TASK: task,
						SUMMARY: escalation?.summary ?? "",
						WHO: sent.who,
					})
				: injected("answered_unsummarized", {
						ID: String(id),
						TASK: task,
						WHO: sent.who,
						TITLE: escalation?.title ?? NOT_READ,
						BODY: escalation?.question.markdown ?? NOT_READ,
					});
		if (store.escalation(id) !== undefined)
			store.setLeaderTold(id, this.ports.now());
		this.ports.memory.deliver(router, {
			text: leaderCopyText(id, about, sent.words),
			origin: "event",
		});
	}
}
