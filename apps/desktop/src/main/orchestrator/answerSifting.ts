/**
 * The master's worded answers to members' escalations, sifted before a leader
 * reads them (`docs/orchestrator.md`, "The person's answer, and the leader's").
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { answerReader, siftPrompt } from "../../model/answerSifting.js";
import { reasonOf } from "../../model/failure.js";
import type { EscalationId, TaskId } from "../../model/ids.js";
import { taskMark } from "../../model/orchestrationNumbers.js";
import { escalationRef } from "../../model/raised.js";
import type { AnswerDelivery } from "../../model/tasks.js";
import { answeredWords } from "./memberMessages.js";
import type { MemberWords } from "./memberWords.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskStore } from "./taskStore.js";
import { answerPictures } from "./events.js";

export interface AnswerSiftingPorts extends Pick<OrchestratorLoop, "observe"> {
	readonly host: Pick<OrchestratorServicePorts, "log" | "screener">;
	readonly store: Pick<
		TaskStore,
		| "answerSifted"
		| "answerTaken"
		| "escalation"
		| "task"
		| "tasks"
		| "transaction"
	>;
	readonly memberWords: MemberWords;
}

export class AnswerSifting {
	constructor(private readonly ports: AnswerSiftingPorts) {}

	/** By their escalation. */
	readonly #running = new Set<EscalationId>();

	/**
	 * Every answer kept as `sifting` and not being read, read: level, so one a
	 * restart cut off is read again. Everything but the member's alone — a reply
	 * that does not read, a step that failed or has no profile, a member that let
	 * go of the task meanwhile — is the leader's: never lost, never held.
	 */
	run(): void {
		for (const task of this.ports.store.tasks())
			for (const answer of task.escalationAnswers ?? [])
				if (
					answer.sifting === true &&
					!this.#running.has(answer.escalationId)
				) {
					this.#running.add(answer.escalationId);
					void this.#sift(task.id, answer).finally(() => {
						this.#running.delete(answer.escalationId);
						this.ports.observe();
					});
				}
	}

	async #sift(id: TaskId, answer: AnswerDelivery): Promise<void> {
		const { host, store } = this.ports;
		const asked = store.escalation(answer.escalationId);
		const { reader, why } = await (async () => {
			if (asked === undefined)
				return { reader: "leader", why: "its question is gone" } as const;
			try {
				const reply = await host.screener(siftPrompt(asked, answer));
				if (reply === undefined)
					return { reader: "leader", why: "no usable profile" } as const;
				const read = answerReader(reply);
				return read === undefined
					? ({ reader: "leader", why: "the reply names nobody" } as const)
					: { reader: read, why: "as judged" };
			} catch (error) {
				return { reader: "leader", why: reasonOf(error).message } as const;
			}
		})();
		// Closed meanwhile, its answers with it.
		const task = store.task(id);
		if (task === undefined) return;
		// Its agent may have been resumed under another id while the words were read.
		const agentId = task.escalationAnswers?.find(
			(one) => one.escalationId === answer.escalationId,
		)?.contactId;
		const alone =
			reader === "member" && this.ports.memberWords.holds(task.id, agentId);
		store.transaction(() => {
			if (!alone) {
				store.answerSifted(task.id, answer.escalationId);
				return;
			}
			store.answerTaken(task.id, answer.escalationId);
			this.ports.memberWords.words(
				task.id,
				"person",
				answeredWords(
					{ number: answer.number, title: answer.title },
					answer.answers,
				),
				answerPictures(answer.answers),
			);
		});
		host.log(
			`[devhub] ${escalationRef(answer.number)}: the person's words are ${alone ? `for the member alone (${taskMark(task.number)}'s instruction)` : "for the leader"}: ${reader === "member" && !alone ? "it no longer holds the task" : why}`,
		);
	}
}
