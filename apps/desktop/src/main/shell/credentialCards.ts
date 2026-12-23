/**
 * The questions about a secret, drawn: may this Agent have it, which login
 * is it, type it once.
 *
 * What is asked and what an answer does is the secrets' (`secretsWiring.ts`).
 * Here is the one rule of where a question is seen: in its asker's
 * conversation when the asker is a GUI Agent (and on the task of one the
 * Orchestrator manages), else as a notice that stands while the question does.
 */

import { answersOf } from "../../ipc/quickPick.js";
import type { AgentWire } from "../../ipc/appShell.js";
import { agentId as parseAgentId, type AgentId } from "../../model/ids.js";
import type { CredentialQuestion } from "../secrets/credentials.js";
import type { AppModel } from "../../model/appModel.js";
import type { Questions } from "../questions/questions.js";
import type { Notices } from "./notices.js";
import type { SecretsWiring } from "./secretsWiring.js";

export interface CredentialCardsPorts {
	/** The model as it is when asked. */
	readonly model: () => AppModel;
	readonly secrets: Pick<SecretsWiring, "questions" | "credentials">;
	readonly questions: Pick<Questions, "answer">;
	readonly notices: Pick<Notices, "board">;
	readonly publishSnapshot: () => void;
	/** The Orchestrator sees its members' questions as they are now. */
	readonly observeTasks: () => void;
}

/** The questions about a secret, on every surface each is drawn on. */
export class CredentialCards {
	readonly #ports: CredentialCardsPorts;

	constructor(ports: CredentialCardsPorts) {
		this.#ports = ports;
	}

	/** The questions about a secret last drawn, by id. */
	#credentialsAsked = "";

	/**
	 * Whether a question about a secret (`Credentials.questions`) is drawn
	 * as a card in its asker's conversation: a GUI Agent's. Any other (a
	 * Workspace's own ssh, a terminal, an Agent in a terminal) has no
	 * conversation to be drawn in and is a standing notice.
	 */
	#credentialCard(question: CredentialQuestion): boolean {
		if (question.card.agentId === undefined) return false;
		let agentId: AgentId;
		try {
			agentId = parseAgentId(question.card.agentId);
		} catch {
			return false;
		}
		return this.#ports.model().agent(agentId)?.presentation === "gui";
	}

	/**
	 * The questions about a secret that are cards in Agent `agentId`'s
	 * conversation: the orchestrator raises a member's on its task too.
	 */
	asks(agentId: string): readonly CredentialQuestion[] {
		return this.#ports.secrets
			.questions()
			.filter(
				(question) =>
					question.card.agentId === agentId && this.#credentialCard(question),
			);
	}

	/** An Agent's questions about a secret, as its conversation draws them. */
	wire(agentId: string): Pick<AgentWire, "credentialQuestions"> {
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

	/**
	 * The questions about a secret changed: the one fact
	 * (`Credentials.questions`), drawn again on every surface. A GUI
	 * Agent's are cards in its conversation (the snapshot); the rest are
	 * notices that stand while their question does, with the input in them.
	 */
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
					const answer =
						(word: string) => (typed?: { text: string; remember: boolean }) => {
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
						summary: `${question.title}（${question.who}）`,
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
		// A task's member's is reflected on its task (`credential_question`).
		this.#ports.observeTasks();
	}
}
