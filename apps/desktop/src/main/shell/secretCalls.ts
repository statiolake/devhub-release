import { WHY_NOT_WAITING } from "../secrets/credentials.js";
import { SECRET_QUESTION_CALLS } from "../../ipc/secretQuestions.js";
import { Refusal } from "../../model/refusal.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import type { Questions } from "../questions/questions.js";
import type { LateServices } from "./lateServices.js";
import type { Notices } from "./notices.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { shellDocument } from "./shellWindow.js";

export interface SecretCallParts {
	readonly secrets: SecretsWiring;
	readonly questions: Questions;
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
			// The window's document only, never a web client or another page. What was
			// typed is handed to the question and to nothing else.
			answerCredentialQuestion: (id, answer) => {
				if (!questions.answer(id, answer))
					throw new Refusal(
						`この質問はもう出ていません (${WHY_NOT_WAITING})。`,
					);
			},
			// The window's document only: the page it opens is on this machine's screen.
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
