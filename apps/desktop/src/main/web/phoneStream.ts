/**
 * The stream a phone's page has open (`webServer.ts`), as what answers a call
 * of the stream's own is told it (`PHONE_STREAM_CALLS`, `ipc/webWire.ts`).
 */

import type { WebConversationClient } from "./webConversations.js";

export interface PhoneStream extends WebConversationClient {
	readonly id: string;
	/** Say on it that it is alive, and `answers` to the page, which asked. */
	alive(answers?: string): void;
	/** Once it is closed: what the page held by it is let go of. */
	onClosed(listener: () => void): void;
}
