/**
 * How much a Claude session has used: how full the main conversation's context
 * is, by the message that said so last, and what its prompt cache saved.
 */

import { PromptCacheTracker } from "./promptCache.js";
import { SYNTHETIC_MODEL } from "../../../../model/tokenTranscripts.js";
import type { ClaudeLine } from "./decode.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import { NO_USAGE, type Usage } from "../../../../model/usage.js";

export class SessionUsage {
	/** The model the top level last wrote with: whose context window the usage is measured against. */
	private mainModel: string | undefined;

	/** Which message the context's size was last taken from (`mainModel`'s). */
	private contextFrom: string | undefined;

	/** The context's size before each message that set it, to go back to if the message is taken back. */
	private contextBefore = new Map<
		string,
		{
			readonly tokens: number | undefined;
			readonly model: string | undefined;
			readonly from: string | undefined;
		}
	>();

	/** The main conversation's prompt cache, from each response's usage. */
	private readonly promptCache = new PromptCacheTracker();

	/** The last message the prompt cache counted: the CLI writes one line per block. */
	private promptCacheMessage: string | undefined;

	constructor(private readonly writer: TranscriptWriter) {}

	/** A message of the main conversation: what it says of its size and of the cache. */
	answered(line: Extract<ClaudeLine, { type: "assistant" }>): void {
		if (
			line.cache !== undefined &&
			line.model !== SYNTHETIC_MODEL &&
			line.messageId !== this.promptCacheMessage
		) {
			// One count per response, the main conversation's only: Claude
			// Code's own `prompt_cache` leaves subagents out too.
			this.promptCacheMessage = line.messageId;
			const promptCache = this.promptCache.record(
				line.cache,
				line.timestamp ?? Date.now(),
			);
			this.writer.usage({ promptCache });
		}
		if (line.contextTokens !== undefined) {
			// The conversation's size is its latest top-level message's: a
			// subagent's messages are its own context, not this one's.
			if (this.contextFrom !== line.messageId) {
				this.contextBefore.set(line.messageId, {
					tokens: this.writer.current.usage?.contextTokens,
					model: this.mainModel,
					from: this.contextFrom,
				});
				this.contextFrom = line.messageId;
			}
			this.mainModel = line.model;
			this.writer.usage({ contextTokens: line.contextTokens });
		}
	}

	/** The CLI took these messages back: the context is as it was before them. */
	takenBack(messages: ReadonlySet<string>): void {
		let restored = false;
		let tokens: number | undefined;
		while (this.contextFrom !== undefined && messages.has(this.contextFrom)) {
			const before = this.contextBefore.get(this.contextFrom);
			this.contextFrom = before?.from;
			this.mainModel = before?.model;
			tokens = before?.tokens;
			restored = true;
		}
		if (restored) {
			this.writer.usage({ contextTokens: tokens });
		}
	}

	/** The conversation was compacted. */
	compacted(): void {
		this.promptCache.compacted();
	}

	/** What a turn used, by the result that ended it. */
	ofTurn(line: Extract<ClaudeLine, { type: "result" }>): Usage {
		return {
			...NO_USAGE,
			inputTokens: line.usage?.inputTokens,
			outputTokens: line.usage?.outputTokens,
			cachedInputTokens: line.usage?.cacheReadTokens,
			costUsd: line.costUsd,
			rateLimits: this.writer.current.usage?.rateLimits,
			contextTokens: this.writer.current.usage?.contextTokens,
			promptCache: this.writer.current.usage?.promptCache,
			contextWindow:
				(this.mainModel === undefined
					? undefined
					: line.contextWindows[this.mainModel]) ??
				this.writer.current.usage?.contextWindow,
		};
	}
}
