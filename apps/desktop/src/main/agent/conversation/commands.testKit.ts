/** What a conversation is told to do in a test (`ConversationCommand`). */

import type { ConversationCommand } from "./protocolAdapter.js";

type Send = Extract<ConversationCommand, { kind: "send" }>;

/** The person's words, without a picture. */
export const aSend = (text: string, over: Partial<Send> = {}): Send => ({
	kind: "send",
	text,
	images: [],
	origin: "person",
	...over,
});
