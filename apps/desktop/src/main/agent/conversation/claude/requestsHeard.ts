/**
 * The requests Claude's output says were answered, each with what it used so
 * far. A message's `assistant` lines carry its usage as of when it began to be
 * written; the end of its stream (`message_delta`) says what it came to, so a
 * streamed message is said again then, under the same key. A subagent's is
 * said as its lines have it: its transcript has the rest
 * (`main/tokenUsage/`).
 */

import type { LiveRequest } from "../../../../model/tokenRequest.js";
import {
	emptyCounts,
	SYNTHETIC_MODEL,
} from "../../../../model/tokenTranscripts.js";
import type { SessionId } from "../../../../model/ids.js";
import type { ClaudeLine, StreamEvent } from "./decode.js";

export class RequestsHeard {
	/** The message each conversation (the main one, null) is writing, and the request it is once a line said so. */
	readonly #writing = new Map<
		string | null,
		{ readonly id: string; request?: LiveRequest }
	>();

	/** The request a complete block's line says; undefined: it says none. `at`: when it was read, for a line with no time of its own. */
	answered(
		line: Extract<ClaudeLine, { type: "assistant" }>,
		sessionId: SessionId | undefined,
		at: number | undefined,
	): LiveRequest | undefined {
		const when = line.timestamp ?? at;
		const { used, model, messageId, parent } = line;
		if (
			sessionId === undefined ||
			when === undefined ||
			used === undefined ||
			model === undefined ||
			model === SYNTHETIC_MODEL ||
			emptyCounts(used.counts)
		)
			return undefined;
		const request: LiveRequest = {
			key: messageId,
			at: when,
			model,
			sessionId,
			...used,
			...(parent === null ? {} : { subagent: parent }),
		};
		const writing = this.#writing.get(parent);
		if (writing?.id === messageId) writing.request = request;
		return request;
	}

	/** The request whose answer ended with this event, whole. */
	streamed(parent: string | null, event: StreamEvent): LiveRequest | undefined {
		switch (event.kind) {
			case "message_start":
				this.#writing.set(parent, { id: event.messageId });
				return undefined;
			case "message_stop":
				this.#writing.delete(parent);
				return undefined;
			case "message_delta": {
				const request = this.#writing.get(parent)?.request;
				if (request === undefined || event.outputTokens === undefined)
					return undefined;
				return {
					...request,
					counts: { ...request.counts, output: event.outputTokens },
				};
			}
			default:
				return undefined;
		}
	}
}
