/**
 * The stream a phone's page has open, as what answers its own calls is told it
 * (`PHONE_STREAM_CALLS`, `ipc/webWire.ts`).
 */

import type { WebConversationClient } from "./webConversations.js";

export interface PhoneStream extends WebConversationClient {
	readonly id: string;
	/** Say on it that it is alive, and `answers` to the page, which asked. */
	alive(answers?: string): void;
	onClosed(listener: () => void): void;
}
