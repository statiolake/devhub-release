/**
 * The pages attached to the engine: a page gets a conversation's snapshot and
 * then its events, batched per turn of this loop. Main opens a conversation
 * before it answers the page, but on another channel, so an attach may overtake
 * it and waits for that.
 */

import type { ConversationEngineOptions } from "./engine.js";
import { AgentConversation } from "../agent/conversation/conversation.js";
import type { ConversationEvent } from "../../model/conversation.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import type { AgentId } from "../../model/ids.js";
import type { EventPort } from "../../ipc/eventPort.js";
import type { EngineToPage, PageToEngine } from "./protocol.js";

export type EnginePort = EventPort<EngineToPage>;

interface Page {
	readonly port: EnginePort;
	readonly agentIds: Set<AgentId>;
	queued: [AgentId, number, ConversationEvent][];
}

export interface EnginePagesOptions
	extends Required<Pick<ConversationEngineOptions, "defer">> {
	readonly conversation: (agentId: AgentId) => AgentConversation | undefined;
	readonly attachWaitMs: ConversationEngineOptions["attachWaitMs"];
}

export function notOpen(agentId: AgentId): string {
	return `the conversation of Agent ${agentId} is not open`;
}

export class EnginePages {
	readonly #options: EnginePagesOptions;
	readonly #pages = new Map<number, Page>();
	/** Attaches that came before main opened their conversation. */
	readonly #waiting = new Map<AgentId, (() => void)[]>();

	constructor(options: EnginePagesOptions) {
		this.#options = options;
	}

	add(enginePage: number, port: EnginePort): void {
		const page: Page = { port, agentIds: new Set(), queued: [] };
		this.#pages.set(enginePage, page);
		port.on("message", ({ data }) => {
			this.#fromPage(enginePage, page, data as PageToEngine);
		});
		port.on("close", () => this.gone(enginePage));
		port.start();
	}

	/** What the page was editing is main's to give up (`HeldEditor`). */
	gone(enginePage: number): void {
		const page = this.#pages.get(enginePage);
		if (page === undefined) return;
		this.#pages.delete(enginePage);
		page.port.close();
	}

	#fromPage(enginePage: number, page: Page, message: PageToEngine): void {
		const agentId = message.agentId;
		switch (message.type) {
			case "attach": {
				const answer = () => {
					if (this.#pages.get(enginePage) !== page) return;
					const conversation = this.#options.conversation(agentId);
					if (conversation === undefined) {
						page.port.postMessage({
							type: "attach-failed",
							rid: message.rid,
							message: notOpen(agentId),
						});
						return;
					}
					// Subscribed as the snapshot is taken: no event falls between. What
					// it holds already goes before it: after it, only what is newer.
					this.#flush(enginePage);
					page.agentIds.add(agentId);
					const { transcript, revision } = conversation.snapshot();
					page.port.postMessage({
						type: "attached",
						rid: message.rid,
						transcript,
						revision,
					});
				};
				if (this.#options.conversation(agentId) !== undefined) {
					answer();
					return;
				}
				const waiters = this.#waiting.get(agentId) ?? [];
				let done = false;
				const once = () => {
					if (done) return;
					done = true;
					answer();
				};
				waiters.push(once);
				this.#waiting.set(agentId, waiters);
				SYSTEM_CLOCK.after(this.#options.attachWaitMs ?? 15_000, once);
				return;
			}
			case "still-followed":
				this.#flush(enginePage);
				page.port.postMessage({
					type: "still-followed",
					rid: message.rid,
					followed: page.agentIds.has(agentId),
				});
				return;
			case "detach":
				page.agentIds.delete(agentId);
				return;
		}
	}

	opened(agentId: AgentId): void {
		for (const waiter of this.#waiting.get(agentId) ?? []) waiter();
		this.#waiting.delete(agentId);
	}

	closed(agentId: AgentId): void {
		for (const page of this.#pages.values()) page.agentIds.delete(agentId);
	}

	publish(agentId: AgentId, revision: number, event: ConversationEvent): void {
		for (const [enginePage, page] of this.#pages) {
			if (!page.agentIds.has(agentId)) continue;
			if (page.queued.length === 0)
				this.#options.defer(() => this.#flush(enginePage));
			page.queued.push([agentId, revision, event]);
		}
	}

	#flush(enginePage: number): void {
		const page = this.#pages.get(enginePage);
		if (page === undefined || page.queued.length === 0) return;
		const batch = page.queued;
		page.queued = [];
		page.port.postMessage({ type: "events", batch });
	}
}
