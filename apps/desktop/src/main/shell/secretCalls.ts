/**
 * What the window's document asks about a secret: the person's answer to a
 * question about one, and one registered where it is missing. Never a web
 * client's, nor another page's.
 */

import { WHY_NOT_WAITING } from "../secrets/credentials.js";
import { SECRET_QUESTION_CALLS } from "../../ipc/secretQuestions.js";
import { Refusal } from "../../model/refusal.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { Questions } from "../questions/questions.js";
import type { LateServices } from "./lateServices.js";
import type { Notices } from "./notices.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { shellDocument } from "./shellWindow.js";

/** What is asked about a secret is answered from. */
export interface SecretCallParts {
	readonly secrets: SecretsWiring;
	readonly questions: Questions;
	/** What each Claude Agent runs on: the API key read again, one gone on with. */
	readonly services: LateServices;
	readonly notices: Notices;
}

export function answerSecretCalls(
	ipc: PageAnswers,
	parts: SecretCallParts,
): void {
	const { secrets, questions, services, notices } = parts;
	answerCalls(
		ipc,
		SECRET_QUESTION_CALLS,
		{
			// The person's answer to a question about a secret, from the card in
			// an Agent's conversation: the window's document only, never a web
			// client or another page. What was typed is handed to the question
			// and to nothing else.
			answerCredentialQuestion: (id, answer) => {
				if (!questions.answer(id, answer))
					throw new Refusal(
						`この質問はもう出ていません (${WHY_NOT_WAITING})。`,
					);
			},
			// The button of a surface that is missing a secret, in the window's
			// document only: the page it opens is on this machine's screen.
			registerSecret: ({ ref, apiAsk }) => {
				secrets.desk.register(
					ref,
					apiAsk === undefined
						? undefined
						: () => {
								void services.billing
									.continueOnApi(apiAsk)
									.catch(notices.sayFailure("API での続行"));
							},
				);
			},
			readApiKeyAgain: () => services.billing.readKeyAgain(),
		},
		shellDocument,
	);
}
