/**
 * The pages attached to the engine: which conversations each follows, and the
 * events waiting to be sent to it. A page attaches over a port main handed it;
 * it is sent the conversation's snapshot and then its events, batched per turn
 * of this loop, without main. An attach may overtake main's opening of the
 * conversation it names, so it waits for that.
 */

import { AgentConversation } from "../agent/conversation/conversation.js";
import type { ConversationEvent } from "../../model/conversation.js";
import type { AgentId } from "../../model/ids.js";
import type { EngineToPage, PageToEngine } from "./protocol.js";

/** A page's end of its port, as both Electron's `MessagePortMain` and a test's fake are. */
export interface EnginePort {
	postMessage(message: EngineToPage): void;
	on(event: "message", listener: (event: { data: unknown }) => void): unknown;
	on(event: "close", listener: () => void): unknown;
	start(): void;
	close(): void;
}

interface Page {
	readonly port: EnginePort;
	readonly agents: Set<AgentId>;
	queued: [AgentId, number, ConversationEvent][];
}

export interface EnginePagesOptions {
	/** The conversation of an Agent, if it is open. */
	readonly conversation: (agentId: AgentId) => AgentConversation | undefined;
	/** `EngineOptions.defer`. */
	readonly defer: (send: () => void) => void;
	/** `EngineOptions.attachWaitMs`. */
	readonly attachWaitMs: number | undefined;
}

/** What is said to who asks for a conversation this engine does not have. */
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

	/** A page's port, from main: it attaches over it. */
	add(pageId: number, port: EnginePort): void {
		const page: Page = { port, agents: new Set(), queued: [] };
		this.#pages.set(pageId, page);
		port.on("message", ({ data }) => {
			this.#fromPage(pageId, page, data as PageToEngine);
		});
		port.on("close", () => this.gone(pageId));
		port.start();
	}

	/** The page is gone, or its port: it follows nothing. What it was editing is main's to give up (`HeldEditor`). */
	gone(pageId: number): void {
		const page = this.#pages.get(pageId);
		if (page === undefined) return;
		this.#pages.delete(pageId);
		page.port.close();
	}

	#fromPage(pageId: number, page: Page, message: PageToEngine): void {
		const agentId = message.agentId as AgentId;
		switch (message.type) {
			case "attach": {
				const answer = () => {
					if (this.#pages.get(pageId) !== page) return;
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
					this.#flush(pageId);
					page.agents.add(agentId);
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
				// Main opens a conversation before it answers the page, but on
				// another channel: the page's attach can overtake it.
				const waiters = this.#waiting.get(agentId) ?? [];
				let done = false;
				const once = () => {
					if (done) return;
					done = true;
					answer();
				};
				waiters.push(once);
				this.#waiting.set(agentId, waiters);
				const timer = setTimeout(once, this.#options.attachWaitMs ?? 15_000);
				(timer as { unref?: () => void }).unref?.();
				return;
			}
			case "still-followed":
				this.#flush(pageId);
				page.port.postMessage({
					type: "still-followed",
					rid: message.rid,
					followed: page.agents.has(agentId),
				});
				return;
			case "detach":
				page.agents.delete(agentId);
				return;
		}
	}

	/** A conversation was opened: the attaches that waited for it are answered. */
	opened(agentId: AgentId): void {
		for (const waiter of this.#waiting.get(agentId) ?? []) waiter();
		this.#waiting.delete(agentId);
	}

	/** A conversation is stopped: nobody follows it. */
	closed(agentId: AgentId): void {
		for (const page of this.#pages.values()) page.agents.delete(agentId);
	}

	/** An event of a conversation's, for the pages that follow it. */
	publish(agentId: AgentId, revision: number, event: ConversationEvent): void {
		for (const [pageId, page] of this.#pages) {
			if (!page.agents.has(agentId)) continue;
			if (page.queued.length === 0)
				this.#options.defer(() => this.#flush(pageId));
			page.queued.push([agentId, revision, event]);
		}
	}

	#flush(pageId: number): void {
		const page = this.#pages.get(pageId);
		if (page === undefined || page.queued.length === 0) return;
		const batch = page.queued;
		page.queued = [];
		page.port.postMessage({ type: "events", batch });
	}
}
