/**
 * The GUI Agents' conversations, followed for the phone's page
 * (`docs/web-ui.md`, "How the page reaches DevHub").
 *
 * A window's page attaches over a port of its own to the conversation
 * engine, so a conversation's events never pass main. The phone is no
 * window page: main holds that port itself, on the phone's behalf, and hands
 * each page the events of the conversations it attached, as the batch a
 * window's page gets (`ConversationEventBatch`). A conversation run in main
 * (no engine) is read from its registry instead.
 */

import type { ConversationEventBatch } from "../../ipc/conversation.js";
import { wireStringify } from "../../ipc/webWire.js";
import type {
	ConversationEvent,
	Transcript,
} from "../../model/conversation.js";
import type { AgentId } from "../../model/domain.js";
import type { EngineToPage, PageToEngine } from "../agentEngine/protocol.js";

/** One end of a port to the engine, as main holds it (`MessagePortMain`). */
export interface EnginePortEnd {
	postMessage(message: PageToEngine): void;
	on(event: "message", listener: (message: { data: unknown }) => void): void;
	start(): void;
	close(): void;
}

/** What the follower needs of the engine (`EngineClient`). */
export interface WebEngine {
	/** A new port: one end handed to the engine, the other returned. */
	openPort(): EnginePortEnd;
	/** The engine was replaced, or gave up: every page attaches again. */
	onReplaced(listener: () => void): void;
}

export interface WebConversationSource {
	/** Whether the Agent's conversation runs in the engine (`ConversationHandle.pagePort`), and its snapshot when it does not. */
	of(agentId: AgentId): Promise<{
		readonly pagePort: boolean;
		snapshot(): Promise<{ transcript: Transcript; revision: number }>;
	}>;
	/** Events of the conversations run in main. */
	onEvent(
		listener: (
			agentId: AgentId,
			revision: number,
			event: ConversationEvent,
		) => void,
	): void;
	/** The Agent's unsent draft, handed out with the attachment. */
	draft(agentId: AgentId): string | undefined;
	readonly engine: WebEngine | undefined;
}

/** One page on a phone: what it attached, and where its pushes go. */
export interface WebConversationClient {
	readonly attached: Set<string>;
	/** A push that must be delivered, its payload already JSON. */
	send(channel: string, payloadJson: string): void;
}

export class WebConversations {
	readonly #source: WebConversationSource;
	readonly #clients = new Set<WebConversationClient>();
	#port: EnginePortEnd | undefined;
	#nextRid = 1;
	readonly #waiting = new Map<
		number,
		{
			resolve: (snapshot: { transcript: Transcript; revision: number }) => void;
			reject: (error: Error) => void;
		}
	>();

	constructor(source: WebConversationSource) {
		this.#source = source;
		source.onEvent((agentId, revision, event) => {
			this.#deliver([[agentId, revision, event]]);
		});
		source.engine?.onReplaced(() => {
			this.#port?.close();
			this.#port = undefined;
			for (const waiter of this.#waiting.values())
				waiter.reject(new Error("the conversation engine was restarted"));
			this.#waiting.clear();
			for (const client of this.#clients) {
				client.attached.clear();
				client.send("conversation.restarted", "null");
			}
		});
	}

	add(client: WebConversationClient): () => void {
		this.#clients.add(client);
		return () => {
			this.#clients.delete(client);
			for (const agentId of client.attached) this.#letGo(agentId);
		};
	}

	async attach(
		client: WebConversationClient,
		agentId: AgentId,
	): Promise<{ transcript: Transcript; revision: number; draft?: string }> {
		const conversation = await this.#source.of(agentId);
		// Listening before the snapshot is read, as a window's page does: an
		// event in between is dropped by the page by its revision.
		client.attached.add(agentId);
		const draft = this.#source.draft(agentId);
		try {
			const snapshot =
				conversation.pagePort && this.#source.engine !== undefined
					? await this.#engineSnapshot(agentId)
					: await conversation.snapshot();
			return { ...snapshot, ...(draft === undefined ? {} : { draft }) };
		} catch (error: unknown) {
			client.attached.delete(agentId);
			throw error;
		}
	}

	detach(client: WebConversationClient, agentId: AgentId): void {
		client.attached.delete(agentId);
		this.#letGo(agentId);
	}

	/** Nobody on a phone follows it any more: the engine stops sending it. */
	#letGo(agentId: string): void {
		for (const client of this.#clients)
			if (client.attached.has(agentId)) return;
		this.#port?.postMessage({ type: "detach", agentId });
	}

	#deliver(batch: ConversationEventBatch): void {
		// Each event is made JSON once, whatever the number of phones; a
		// phone's frame is the events it follows, joined.
		const json: (string | undefined)[] = [];
		for (const client of this.#clients) {
			const mine: string[] = [];
			batch.forEach((entry, i) => {
				if (client.attached.has(entry[0]))
					mine.push((json[i] ??= wireStringify(entry)));
			});
			if (mine.length > 0)
				client.send("conversation.events", `[${mine.join(",")}]`);
		}
	}

	#engineSnapshot(
		agentId: string,
	): Promise<{ transcript: Transcript; revision: number }> {
		const port = this.#ensurePort();
		const rid = this.#nextRid++;
		return new Promise((resolve, reject) => {
			this.#waiting.set(rid, { resolve, reject });
			port.postMessage({ type: "attach", agentId, rid });
		});
	}

	#ensurePort(): EnginePortEnd {
		if (this.#port !== undefined) return this.#port;
		const engine = this.#source.engine;
		if (engine === undefined)
			throw new Error("no conversation engine to attach to");
		const port = engine.openPort();
		port.on("message", ({ data }) => {
			const message = data as EngineToPage;
			switch (message.type) {
				case "events":
					this.#deliver(message.batch);
					return;
				case "attached":
					this.#waiting.get(message.rid)?.resolve({
						transcript: message.transcript,
						revision: message.revision,
					});
					this.#waiting.delete(message.rid);
					return;
				case "attach-failed":
					this.#waiting.get(message.rid)?.reject(new Error(message.message));
					this.#waiting.delete(message.rid);
					return;
			}
		});
		port.start();
		this.#port = port;
		return port;
	}
}
