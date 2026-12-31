import { askerText } from "../questions/questions.js";
/**
 * The questions about a secret, drawn: may this Agent have it, which login
 * is it, type it once.
 *
 * What is asked and what an answer does is the secrets' (`secretsWiring.ts`).
 * Here is the one rule of where a question is seen: in its asker's
 * conversation when the asker is a GUI Agent (and on the task of one the
 * Orchestrator manages), else as a notice that stands while the question does.
 */

import { hasConversation } from "../../model/turns.js";
import type { NoticeTypedWire } from "../../ipc/notices.js";
import { answersOf } from "../../ipc/quickPick.js";
import type { AgentWire } from "../../ipc/appShell.js";
import type { CredentialQuestion } from "../secrets/credentials.js";
import type { AppModel } from "../../model/appModel.js";
import type { Questions } from "../questions/questions.js";
import type { Notices } from "./notices.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { type AgentId } from "../../model/ids.js";

export interface CredentialCardsPorts {
	readonly model: () => AppModel;
	readonly secrets: Pick<SecretsWiring, "questions" | "credentials">;
	readonly questions: Pick<Questions, "answer">;
	readonly notices: Pick<Notices, "board">;
	readonly publishSnapshot: () => void;
	/** The Orchestrator sees its members' questions as they are now. */
	readonly observeTasks: () => void;
}

export class CredentialCards {
	readonly #ports: CredentialCardsPorts;

	constructor(ports: CredentialCardsPorts) {
		this.#ports = ports;
	}

	#credentialsAsked = "";

	/**
	 * Any other than a GUI Agent's (a Workspace's own ssh, a terminal, an Agent in
	 * a terminal) has no conversation to be drawn in.
	 */
	#credentialCard(question: CredentialQuestion): boolean {
		const agentId = question.card.agentId;
		return (
			agentId !== undefined &&
			hasConversation(this.#ports.model().agent(agentId))
		);
	}

	asks(agentId: AgentId): readonly CredentialQuestion[] {
		return this.#ports.secrets
			.questions()
			.filter(
				(question) =>
					question.card.agentId === agentId && this.#credentialCard(question),
			);
	}

	wire(agentId: AgentId): Pick<AgentWire, "credentialQuestions"> {
		const cards = this.asks(agentId);
		return cards.length === 0
			? {}
			: {
					credentialQuestions: cards.map((question) => ({
						id: question.id,
						title: question.title,
						question: question.question,
						rows: answersOf(question.rows),
						...(question.card.input === undefined
							? {}
							: { input: question.card.input }),
					})),
				};
	}

	questionsChanged(): void {
		const asked = this.#ports.secrets.credentials
			.questions()
			.map((question) => question.id)
			.join(" ");
		// A question of another kind came or went: these are as they were.
		if (asked === this.#credentialsAsked) return;
		this.#credentialsAsked = asked;
		this.#ports.notices.board.conditions(
			"credential-question",
			this.#ports.secrets.credentials
				.questions()
				.filter((question) => !this.#credentialCard(question))
				.map((question) => {
					const { input } = question.card;
					// The refusal first, the question's own answer last.
					const ordered = [
						...question.rows.filter((row) => row.refuses === true),
						...question.rows.filter((row) => row.refuses !== true).reverse(),
					];
					const typedBy = ordered.findIndex((row) => row.word === input?.row);
					const answer = (word: string) => (typed?: NoticeTypedWire) => {
						this.#ports.questions.answer(question.id, {
							word,
							...(typed === undefined
								? {}
								: { text: typed.text, remember: typed.remember }),
						});
					};
					return {
						key: `credential-question:${question.id}`,
						level: "info" as const,
						summary: `${question.title}（${askerText(question.who)}）`,
						detail: question.question,
						...(input === undefined || typedBy < 0
							? {}
							: {
									input: {
										action: typedBy,
										label: input.label,
										...(input.remember === undefined
											? {}
											: { remember: input.remember }),
									},
								}),
						actions: ordered.map((row) => ({
							label: row.label,
							run: answer(row.word),
						})),
					};
				}),
		);
		this.#ports.publishSnapshot();
		this.#ports.observeTasks();
	}
}
