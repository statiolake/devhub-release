/**
 * The master's worded answers to members' escalations, sifted before a leader
 * reads them (`docs/orchestrator.md`, "The person's answer, and the leader's").
 */

import type { OrchestratorLoop } from "./orchestratorLoop.js";
import { answerReader, siftPrompt } from "../../model/answerSifting.js";
import { reasonOf } from "../../model/failure.js";
import type { EscalationId } from "../../model/orchestrationIds.js";
import { taskMark } from "../../model/orchestrationIds.js";
import { escalationRef } from "../../model/raised.js";
import type { AnswerDelivery, Task } from "../../model/tasks.js";
import { answeredWords } from "./memberMessages.js";
import type { MemberWords } from "./memberWords.js";
import type { OrchestratorServicePorts } from "./orchestratorService.js";
import type { TaskStore } from "./taskStore.js";

export interface AnswerSiftingPorts extends Pick<OrchestratorLoop, "observe"> {
	/** What the service was handed. */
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

	/** The answers being read now, by their escalation. */
	readonly #running = new Set<EscalationId>();

	/**
	 * Every answer kept as `sifting` and not being read, read: level, so one a
	 * restart cut off is read again. The member's alone: its instruction, no
	 * leader told. Everything else — the leader's verdict, a reply that does
	 * not read, a step that failed or has no profile, a member that let go of
	 * the task meanwhile — is the leader's: never lost, never held.
	 */
	run(): void {
		for (const task of this.ports.store.tasks())
			for (const answer of task.escalationAnswers ?? [])
				if (answer.sifting === true && !this.#running.has(answer.escalation)) {
					this.#running.add(answer.escalation);
					void this.#sift(task, answer).finally(() => {
						this.#running.delete(answer.escalation);
						this.ports.observe();
					});
				}
	}

	async #sift(task: Task, answer: AnswerDelivery): Promise<void> {
		const { host, store } = this.ports;
		const asked = store.escalation(answer.escalation);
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
		if (store.task(task.id) === undefined) return;
		const agentId = asked?.agentId;
		const alone =
			reader === "member" &&
			agentId !== undefined &&
			this.ports.memberWords.holds(task.id, agentId);
		store.transaction(() => {
			if (!alone) {
				store.answerSifted(task.id, answer.escalation);
				return;
			}
			store.answerTaken(task.id, answer.escalation);
			this.ports.memberWords.words(
				task.id,
				"person",
				answeredWords(
					{ id: answer.escalation, title: answer.title },
					answer.answers,
				),
				answer.answers.flatMap((one) => one.pictures ?? []),
			);
		});
		host.log(
			`[devhub] ${escalationRef(answer.escalation)}: the person's words are ${alone ? `for the member alone (${taskMark(task.id)}'s instruction)` : "for the leader"}: ${reader === "member" && !alone ? "it no longer holds the task" : why}`,
		);
	}
}
