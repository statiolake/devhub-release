/** A conversation run in the test itself, as main holds one, and where it keeps what it holds. */

import type { PendingId } from "../../../model/conversation.js";
import type { AgentConversation } from "./conversation.js";
import type { ConversationHandle } from "./handle.js";
import type { HeldKeeping } from "./heldMessages.js";
import type { HeldRecord, WordsToSay } from "./heldRecord.js";

export function handleOf(
	conversation: AgentConversation,
	record: HeldRecord,
): ConversationHandle {
	// eslint-disable-next-line no-restricted-syntax -- the conversation itself, and the three members a handle adds
	return new Proxy(conversation, {
		get: (target, key) => {
			if (key === "opened") return true;
			if (key === "held") return record.messages;
			if (key === "say")
				return (words: WordsToSay) => sayTo(record, target, words);
			if (key === "snapshot") return async () => target.snapshot();
			const value: unknown = Reflect.get(target, key, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	}) as unknown as ConversationHandle;
}

/** Have `words` said as main does (`EngineClient.conversation`): to `conversation`, if one is open. */
export function sayTo(
	record: HeldRecord,
	conversation: AgentConversation | undefined,
	words: WordsToSay,
): PendingId {
	const message = record.say(words);
	void conversation?.given(message);
	return message.id;
}

export function keepingOf(record: HeldRecord): HeldKeeping {
	return {
		get kept() {
			return record.opening();
		},
		keep: async (messages, gone) => record.keep(messages, gone),
	};
}
