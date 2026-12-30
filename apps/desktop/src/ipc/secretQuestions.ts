/**
 * What the window asks about a secret: the answer to a question of DevHub's,
 * where a missing one is typed, and one more read of one that could not be read. The window's document alone: the phone
 * and every other page have none of it.
 */

import { call, family, nothing } from "./calls.js";
import {
	agent,
	flag,
	named,
	optional,
	record,
	type Taken,
	takes,
	text,
} from "./takes.js";

const credentialAnswer = record({
	word: text,
	text: optional(text),
	remember: optional(flag),
});
export type CredentialAnswer = Taken<typeof credentialAnswer>;

/** What a button that registers a missing secret names (`registerSecret`): never a value. */
const secretMissing = record({ ref: text, apiAsk: optional(agent) });
type SecretMissingWire = Taken<typeof secretMissing>;

export const SECRET_QUESTION_CALLS = family(
	"secretQuestions",
	{
		/**
		 * What was typed goes to main in this call and nowhere else. Rejects when the
		 * question no longer stands.
		 */
		answerCredentialQuestion: call<
			(id: string, answer: CredentialAnswer) => void
		>({ heard: takes(["id", named], ["answer", credentialAnswer]) }),
		/**
		 * The button on a surface that is missing a secret: the Settings window's
		 * シークレット page, at the field for `ref`'s value (`SecretDesk`). `apiAsk`:
		 * the Agent stopped at Claude's 5-hour limit that goes on with the key once
		 * it is registered.
		 */
		registerSecret: call<(request: SecretMissingWire) => void>({
			heard: takes(["request", secretMissing]),
		}),
		/**
		 * 「再試行」 (`AgentBilling.readKeyAgain`). Rejects, saying why, when it
		 * still cannot be read.
		 */
		readApiKeyAgain: call<() => void>({ heard: nothing }),
	},
	"window",
);
