/**
 * The GUI Agents' conversations, followed for the phone's page
 * (`docs/web-ui.md`, "How the page reaches DevHub" and "When the phone is out
 * of touch").
 *
 * A window's page attaches over a port of its own to the conversation engine,
 * so a conversation's events never pass main. The phone is no window page: main
 * holds that port itself, on the phone's behalf.
 */

import type { WebSessionId } from "../../model/ids.js";
import type { WebSessions } from "./webSessions.js";
import {
	eventPlace,
	type ConversationSnapshot,
} from "../../ipc/conversation.js";
import { randomUUID } from "node:crypto";
import type { ConversationEventBatch } from "../../ipc/conversation.js";
import {
	CALL_KEPT_MS,
	CONVERSATION_EVENTS,
	CONVERSATION_RESTARTED,
	type ConversationAskWire,
	type ConversationHeldWire,
	type EarlierWire,
	type WebAttachmentWire,
	wireStringify,
} from "../../ipc/webWire.js";
import type { HeldEditor, TranscriptEntry } from "../../model/conversation.js";
import { endBegins } from "../../model/conversationEnd.js";
import type { AgentId } from "../../model/ids.js";
import type { EventPort } from "../../ipc/eventPort.js";
import type { EngineToPage, PageToEngine } from "../agentEngine/protocol.js";

/** One end of a port to the engine, as main holds it (`MessagePortMain`). */
export type EnginePortEnd = EventPort<PageToEngine>;

export interface WebEngine {
	/** One end handed to the engine, the other returned. */
	openPort(): EnginePortEnd;
	onReplaced(listener: () => void): void;
}

export interface WebConversationSource {
	/** The Agent's conversation is open in the engine once this resolves. */
	open(agentId: AgentId): Promise<unknown>;
	/** The Agent's unsent draft, handed out with the attachment (`Drafts.forPage`). */
	draft(agentId: AgentId): Promise<string>;
	/** `by` has none of the Agent's held messages open any more. */
	stopEditing(agentId: AgentId, by: HeldEditor): void;
	readonly engine: WebEngine;
}

/** One page on a phone. */
export interface WebConversationClient {
	readonly sessionId: WebSessionId;
	readonly attached: Set<AgentId>;
	/** A push that must be delivered, its payload already JSON. */
	send(channel: string, payloadJson: string): void;
}

/**
 * What the events kept of one conversation come to, as JSON: a fraction of
 * what a page is sent of a long one anew, and more than half an hour of most
 * Agents' work, the words of their answers as they stream included.
 */
const KEPT_BYTES = 1024 * 1024;

/**
 * What a part of the entries before the end comes to, as JSON: less than half
 * a second of a slow line, which is what a break costs. Smaller ones would
 * each be compressed worse, and wait for each other.
 */
const PART_BYTES = 256 * 1024;

/** In order; an entry larger than a part is one by itself. */
function inParts(
	entries: readonly TranscriptEntry[],
): readonly (readonly TranscriptEntry[])[] {
	const parts: TranscriptEntry[][] = [];
	let bytes = 0;
	for (const entry of entries) {
		const more = wireStringify(entry).length;
		const last = parts.at(-1);
		if (last !== undefined && bytes + more <= PART_BYTES) {
			last.push(entry);
			bytes += more;
		} else {
			parts.push([entry]);
			bytes = more;
		}
	}
	return parts;
}

/**
 * A conversation followed without a gap from some event on, under a name of
 * its own, and its last events.
 */
class Followed {
	readonly run = randomUUID();
	readonly #events: {
		readonly entry: ConversationEventBatch[number];
		readonly bytes: number;
	}[] = [];
	#bytes = 0;
	/** The event before the first one kept, and the last there was. */
	#before: number;
	#last: number;
	/** The last there was when a page of it went away: none that went has more. */
	#left: number;

	constructor(revision: number) {
		this.#before = revision;
		this.#last = revision;
		this.#left = revision;
	}

	leave(): void {
		this.#left = this.#last;
	}

	/** Whether a page that went away may still go on from what it has. */
	get awaited(): boolean {
		return this.#before <= this.#left;
	}

	/** Whether the conversation as of `revision` can be gone on from. */
	reaches(revision: number): boolean {
		return this.#before <= revision && revision <= this.#last;
	}

	/** The next event. False: it is not the next, so what is followed is another conversation. */
	take(entry: ConversationEventBatch[number], bytes: number): boolean {
		if (eventPlace(this.#last, entry[1]) !== "next") return false;
		this.#last = entry[1];
		this.#events.push({ entry, bytes });
		this.#bytes += bytes;
		while (this.#bytes > KEPT_BYTES) {
			const first = this.#events.shift()!;
			this.#before = first.entry[1];
			this.#bytes -= first.bytes;
		}
		return true;
	}

	/** Nothing when it cannot go on from `held`. */
	since(held: ConversationHeldWire): ConversationEventBatch | undefined {
		if (held.run !== this.run || !this.reaches(held.revision)) return undefined;
		return this.#events
			.map(({ entry }) => entry)
			.filter(([, revision]) => eventPlace(held.revision, revision) !== "held");
	}
}

export const heldEditor = (sessionId: WebSessionId): HeldEditor => ({
	kind: "phone",
	sessionId,
});

type EngineAnswer = Exclude<EngineToPage, { readonly type: "events" }>;

interface Earlier {
	readonly agentId: AgentId;
	readonly parts: ReturnType<typeof inParts>;
	readonly drop: NodeJS.Timeout;
}

export class WebConversations {
	readonly #source: WebConversationSource;
	readonly #clients = new Set<WebConversationClient>();
	readonly #followed = new Map<AgentId, Followed>();
	/** By the id each page was given for its own (`EarlierWire`). */
	readonly #earlier = new Map<string, Earlier>();
	/** The sign-ins that opened a held message of an Agent's to change it, since they last let go. */
	readonly #editing = new Map<AgentId, Set<WebSessionId>>();
	#port: EnginePortEnd | undefined;
	#nextRid = 1;
	readonly #waiting = new Map<
		number,
		{
			resolve: (answer: EngineAnswer) => void;
			reject: (error: Error) => void;
		}
	>();

	constructor(source: WebConversationSource) {
		this.#source = source;
		source.engine.onReplaced(() => {
			this.#port?.close();
			this.#port = undefined;
			this.#followed.clear();
			this.#dropEarlier();
			for (const waiter of this.#waiting.values())
				waiter.reject(new Error("the conversation engine was restarted"));
			this.#waiting.clear();
			for (const client of this.#clients) {
				client.attached.clear();
				client.send(CONVERSATION_RESTARTED, "null");
			}
		});
	}

	/** A page's stream is open; what is returned is called once it is not. */
	add(client: WebConversationClient): () => void {
		this.#clients.add(client);
		return () => {
			this.#clients.delete(client);
			// What it followed is followed on: it may come back.
			for (const agentId of client.attached)
				this.#followed.get(agentId)?.leave();
		};
	}

	async attach(
		client: WebConversationClient,
		agentId: AgentId,
		{ held, opensAt }: ConversationAskWire = {},
	): Promise<WebAttachmentWire> {
		await this.#source.open(agentId);
		// An Agent started again has another conversation, which the engine
		// sends to nobody until it is attached.
		if (this.#followed.has(agentId) && !(await this.#stillFollowed(agentId)))
			this.#followed.delete(agentId);
		const since =
			held === undefined ? undefined : this.#followed.get(agentId)?.since(held);
		if (since !== undefined) {
			client.attached.add(agentId);
			return { kind: "rest", events: since };
		}
		// Listening before the snapshot is read, as a window's page does: an
		// event in between is dropped by the page by its revision.
		client.attached.add(agentId);
		try {
			const draft = await this.#source.draft(agentId);
			const { transcript, revision } = await this.#engineSnapshot(agentId);
			const { run } = this.#follow(agentId, revision);
			const { entries } = transcript;
			const begins = endBegins(entries, opensAt);
			const first = { kind: "anew", run, revision, draft } as const;
			if (begins === 0) return { ...first, transcript };
			return {
				...first,
				transcript: { ...transcript, entries: entries.slice(begins) },
				earlier: this.#keepEarlier(agentId, entries.slice(0, begins)),
			};
		} catch (error: unknown) {
			client.attached.delete(agentId);
			throw error;
		}
	}

	earlier(id: string, part: number): readonly TranscriptEntry[] | null {
		const earlier = this.#earlier.get(id);
		earlier?.drop.refresh();
		return earlier?.parts[part] ?? null;
	}

	#keepEarlier(
		agentId: AgentId,
		entries: readonly TranscriptEntry[],
	): EarlierWire {
		const id = randomUUID();
		const parts = inParts(entries);
		const drop = setTimeout(() => this.#earlier.delete(id), CALL_KEPT_MS);
		drop.unref();
		this.#earlier.set(id, { agentId, parts, drop });
		return { id, parts: parts.length };
	}

	#dropEarlier(agentId?: AgentId): void {
		for (const [id, { agentId: of, drop }] of this.#earlier) {
			if (agentId !== undefined && of !== agentId) continue;
			clearTimeout(drop);
			this.#earlier.delete(id);
		}
	}

	detach(client: WebConversationClient, agentId: AgentId): void {
		client.attached.delete(agentId);
		if (!this.#shown(agentId)) this.#letGo(agentId);
		else
			this.#stopEditing(
				agentId,
				(sessionId) =>
					sessionId === client.sessionId && !this.#shown(agentId, sessionId),
			);
	}

	/** Known from here on (`#editing`), to be given up. */
	editor(sessionId: WebSessionId, agentId: AgentId): HeldEditor {
		const editing = this.#editing.get(agentId) ?? new Set();
		this.#editing.set(agentId, editing.add(sessionId));
		return heldEditor(sessionId);
	}

	/** A sign-in ended: one that no longer `stands` changes nothing any more. */
	signedOut(stands: WebSessions["stands"]): void {
		for (const agentId of this.#editing.keys())
			this.#stopEditing(agentId, (sessionId) => !stands(sessionId));
	}

	#stopEditing(
		agentId: AgentId,
		gone: (sessionId: WebSessionId) => boolean,
	): void {
		const editing = this.#editing.get(agentId);
		if (editing === undefined) return;
		for (const sessionId of [...editing].filter(gone)) {
			editing.delete(sessionId);
			this.#source.stopEditing(agentId, heldEditor(sessionId));
		}
		if (editing.size === 0) this.#editing.delete(agentId);
	}

	/** Whether a page that is here follows it: one of `session`, if it is given. */
	#shown(agentId: AgentId, sessionId?: WebSessionId): boolean {
		for (const client of this.#clients)
			if (
				client.attached.has(agentId) &&
				(sessionId === undefined || client.sessionId === sessionId)
			)
				return true;
		return false;
	}

	/** No page will go on from what it has of it: the engine stops sending it. */
	#letGo(agentId: AgentId): void {
		this.#followed.delete(agentId);
		this.#stopEditing(agentId, () => true);
		this.#dropEarlier(agentId);
		this.#port?.postMessage({ type: "detach", agentId });
	}

	/** The conversation, just read as of `revision`, is followed from there or from before. */
	#follow(agentId: AgentId, revision: number): Followed {
		const known = this.#followed.get(agentId);
		if (known?.reaches(revision) === true) return known;
		const followed = new Followed(revision);
		this.#followed.set(agentId, followed);
		return followed;
	}

	#deliver(batch: ConversationEventBatch): void {
		// Each event is made JSON once, whatever the number of phones; a
		// phone's frame is the events it follows, joined.
		const json: (string | undefined)[] = [];
		const jsonOf = (i: number) => (json[i] ??= wireStringify(batch[i]));
		for (const client of this.#clients) {
			const mine: string[] = [];
			batch.forEach(([agentId], i) => {
				if (client.attached.has(agentId)) mine.push(jsonOf(i));
			});
			if (mine.length > 0)
				client.send(CONVERSATION_EVENTS, `[${mine.join(",")}]`);
		}
		batch.forEach((entry, i) => {
			const [agentId, revision] = entry;
			const followed = this.#followed.get(agentId);
			if (followed === undefined) return;
			if (!followed.take(entry, jsonOf(i).length))
				this.#followed.set(agentId, new Followed(revision));
			else if (!followed.awaited && !this.#shown(agentId)) this.#letGo(agentId);
		});
	}

	/** Whether the engine still sends the conversation main began to follow. */
	async #stillFollowed(agentId: AgentId): Promise<boolean> {
		if (this.#port === undefined) return false;
		const answer = await this.#askEngine({ type: "still-followed", agentId });
		return answer.type === "still-followed" && answer.followed;
	}

	async #engineSnapshot(agentId: AgentId): Promise<ConversationSnapshot> {
		const answer = await this.#askEngine({ type: "attach", agentId });
		if (answer.type !== "attached")
			throw new Error(`the conversation engine answered ${answer.type}`);
		return answer;
	}

	#askEngine(
		asked: Omit<Extract<PageToEngine, { rid: number }>, "rid">,
	): Promise<EngineAnswer> {
		const port = this.#ensurePort();
		const rid = this.#nextRid++;
		return new Promise((resolve, reject) => {
			this.#waiting.set(rid, { resolve, reject });
			port.postMessage({ ...asked, rid });
		});
	}

	#ensurePort(): EnginePortEnd {
		if (this.#port !== undefined) return this.#port;
		const port = this.#source.engine.openPort();
		port.on("message", ({ data }) => {
			const message = data as EngineToPage;
			if (message.type === "events") {
				this.#deliver(message.batch);
				return;
			}
			const waiter = this.#waiting.get(message.rid);
			this.#waiting.delete(message.rid);
			if (message.type === "attach-failed")
				waiter?.reject(new Error(message.message));
			else waiter?.resolve(message);
		});
		port.start();
		this.#port = port;
		return port;
	}
}
