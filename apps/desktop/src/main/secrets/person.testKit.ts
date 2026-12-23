/**
 * The person at DevHub's window, for the tests of what asks them
 * (`Credentials.questions`): every question put is kept in `seen` and
 * answered with what `answer` gives (a row's word, or the word with what
 * was typed); undefined leaves it standing.
 */

import type { CredentialQuestion, Credentials } from "./credentials.js";
import type { Questions } from "../questions/questions.js";

/** What the person does with a question: a row's word, or a whole answer. */
export type PersonAnswer =
	| string
	| Parameters<Questions["answer"]>[1]
	| undefined;

export function person(
	questions: Questions,
	credentials: Credentials,
	seen: CredentialQuestion[],
	answer: (
		question: CredentialQuestion,
	) => Promise<PersonAnswer> | PersonAnswer,
): void {
	const known = new Set<string>();
	questions.onChanged(() => {
		for (const question of credentials.questions()) {
			if (known.has(question.id)) continue;
			known.add(question.id);
			seen.push(question);
			void Promise.resolve(answer(question)).then((given) => {
				if (given !== undefined)
					questions.answer(
						question.id,
						typeof given === "string" ? { word: given } : given,
					);
			});
		}
	});
}
