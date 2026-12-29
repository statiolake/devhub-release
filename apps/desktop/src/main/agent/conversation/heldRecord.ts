/**
 * What a conversation holds, as main has it: every message of its list
 * (`heldMessages.ts`), the person's and DevHub's, in memory and on disk.
 *
 * The list is the conversation's own, from the Agent's making to its leaving:
 * the Agent need not have started, and the engine that runs the conversation
 * may end without DevHub ending. So what DevHub has said to an Agent is put
 * in the list here, and is held once `say` returns; the engine is opened with
 * the list as it is (`opening`), is handed what is said after that, and says
 * each change it makes to it before it acts on it (`keep`). On disk is what a
 * restart of DevHub is to find of it (`survives`).
 *
 * When a message goes is the engine's alone ("The messages, held",
 * `conversation.ts`). Whoever had one of DevHub's said is told once what
 * became of it (`WordsToSay.settled`).
 */

import type { AgentId } from "../../../model/ids.js";
import {
	newPendingId,
	standsHeld,
	underReview,
	waitsFor,
	WAITING,
	type PendingMessage,
	type SentImage,
	type InjectedOrigin,
	type PendingId,
} from "../../../model/conversation.js";
import {
	NO_INJECTION,
	type AgentInjection,
} from "../../../model/agentReading.js";
import type { AgentRecordStore } from "./agentRecords.js";
import {
	beingWritten,
	survives,
	withAgreed,
	withGiven,
	writesLeft,
	type LetGo,
} from "./heldMessages.js";
import type { ConversationFacts } from "./reading.js";

/** Something to say to an Agent. */
export interface WordsToSay {
	readonly text: string;
	/** Who has it said, as the conversation labels it. */
	readonly origin: InjectedOrigin;
	readonly images?: readonly SentImage[];
	/** Its wording waits for the person to agree to it (`agree`). */
	readonly review?: boolean;
	/**
	 * Told once what became of it. Whoever is told keeps the words too, and
	 * says them again after a restart of DevHub (`DevhubWords.owned`).
	 */
	readonly settled?: (outcome: WordsOutcome) => void;
}

/**
 * What became of words, once they are held no more:
 * - `written`: written into the Agent's conversation, `written` being its
 *   count after them (`WriteReceipt`). Its CLI has them, and the conversation
 *   says from here what became of them — taken, answered by a turn's end, or
 *   dropped (`Transcript.dropped`).
 * - `withdrawn`: taken back unwritten, by the person or by who had them said.
 * - `failed`: never delivered: the Agent ended first.
 */
export type WordsOutcome =
	| { readonly kind: "written"; readonly written: number }
	| { readonly kind: "withdrawn" }
	| { readonly kind: "failed" };

export class HeldRecord {
	readonly #disk: AgentRecordStore<readonly PendingMessage[]>;
	readonly #agentId: AgentId;
	readonly #changed: () => void;
	readonly #settled = new Map<PendingId, (outcome: WordsOutcome) => void>();
	#messages: readonly PendingMessage[];

	constructor(
		/** `held-messages.json`. */
		disk: AgentRecordStore<readonly PendingMessage[]>,
		agentId: AgentId,
		/** Told each time the list changed. */
		changed: () => void = () => undefined,
	) {
		this.#disk = disk;
		this.#agentId = agentId;
		this.#changed = changed;
		this.#messages = disk.get(agentId) ?? [];
	}

	/** All that is held for the Agent. */
	get messages(): readonly PendingMessage[] {
		return this.#messages;
	}

	/**
	 * The list, for an engine about to open the conversation with it: what the
	 * one before it left being written stands (`writesLeft`).
	 */
	opening(): readonly PendingMessage[] {
		const messages = writesLeft(this.#messages);
		if (messages !== this.#messages) this.#put(messages);
		return messages;
	}

	/**
	 * The engine's list is `messages` now, having let `gone` go: on disk once
	 * this returns, and throws when it could not be. One that is in neither was
	 * said since, and is on its way there.
	 */
	keep(messages: readonly PendingMessage[], gone: readonly LetGo[]): void {
		// Written is written, whatever becomes of the record of it.
		for (const { id, written } of gone) {
			if (written === undefined) continue;
			this.#messages = this.#messages.filter((each) => each.id !== id);
			this.#settle(id, { kind: "written", written });
		}
		const known = new Set([...messages, ...gone].map((each) => each.id));
		this.#put(
			this.#messages
				.filter((each) => !known.has(each.id))
				.reduce(withGiven, messages),
		);
		for (const { id, written } of gone)
			if (written === undefined) this.#settle(id, { kind: "withdrawn" });
	}

	/**
	 * Have `words` said: held once this returns. Throws, holding nothing, when
	 * they could not be kept. Empty words are a caller's bug: an empty message
	 * is not a harmless version of saying nothing.
	 */
	say(words: WordsToSay): PendingMessage {
		refuseEmpty(words.text);
		const message: PendingMessage = {
			id: newPendingId(),
			text: words.text,
			images: words.images ?? [],
			state: words.review === true ? { kind: "review" } : WAITING,
			devhub: {
				origin: words.origin,
				...(words.settled === undefined ? {} : { owned: true }),
			},
		};
		this.hold(message);
		if (words.settled !== undefined)
			this.#settled.set(message.id, words.settled);
		return message;
	}

	/** Hold `message`, if it is not held already. */
	hold(message: PendingMessage): void {
		if (!this.#has(message.id)) this.#put(withGiven(this.#messages, message));
	}

	/**
	 * With no engine to ask: the person agreed to the wording of words under
	 * review, as `text`. Whether they are still held.
	 */
	agree(id: PendingId, text: string): boolean {
		refuseEmpty(text);
		this.#put(withAgreed(this.#messages, id, text));
		return this.#has(id);
	}

	/**
	 * With no engine to ask: take words back. Whether they were still held, and
	 * their write had not begun: one that had may have been sent, which the
	 * next engine says.
	 */
	withdraw(id: PendingId): boolean {
		const message = this.#messages.find((each) => each.id === id);
		if (message === undefined || beingWritten(message)) return false;
		this.#put(this.#messages.filter((each) => each !== message));
		this.#settle(id, { kind: "withdrawn" });
		return true;
	}

	/**
	 * The Agent leaves, and what it was never told with it. That is the one
	 * delivery failure nothing can retry, so it is said, not dropped in silence.
	 */
	end(): void {
		const untold = this.#messages.filter((each) => each.devhub !== undefined);
		this.#put([]);
		for (const message of untold) {
			const { id, text } = message;
			console.error(
				`[devhub] agent ${this.#agentId} ended with text never delivered (${underReview(message) ? "under review" : "agreed"}): ${text.slice(0, 120)}`,
			);
			this.#settle(id, { kind: "failed" });
		}
	}

	#has(id: PendingId): boolean {
		return this.#messages.some((each) => each.id === id);
	}

	/** On disk first. */
	#put(messages: readonly PendingMessage[]): void {
		const kept = messages.filter(survives);
		this.#disk.set(this.#agentId, kept.length === 0 ? undefined : kept);
		this.#messages = messages;
		this.#changed();
	}

	#settle(id: PendingId, outcome: WordsOutcome): void {
		const settled = this.#settled.get(id);
		this.#settled.delete(id);
		settled?.(outcome);
	}
}

function refuseEmpty(text: string): void {
	if (text.trim().length === 0)
		throw new Error("an Agent cannot be sent empty text");
}

/**
 * How DevHub's words for an Agent stand, for its row and for who had them
 * said: `held` is the list, `facts` what its conversation says, once an
 * engine has it.
 */
export function injectionOf(
	held: readonly PendingMessage[],
	facts:
		| Pick<
				ConversationFacts,
				"written" | "sending" | "silentSince" | "loopAt" | "unasked"
		  >
		| undefined,
): AgentInjection {
	const waiting = held.filter((each) => each.devhub !== undefined);
	const next = nextOfDevhubs(held);
	const waits = next && waitsFor(next);
	const goes =
		waiting.length > 0 &&
		(facts?.unasked !== true || next === undefined || standsHeld(next));
	return {
		...NO_INJECTION,
		queued: waiting.length,
		...(facts?.sending === true || goes ? { coming: true as const } : {}),
		...(waits?.kind === "again" ? { failed: waits.failure } : {}),
		...(facts === undefined
			? {}
			: {
					...(facts.silentSince === undefined
						? {}
						: { silentSince: facts.silentSince }),
					written: facts.written,
					...(facts.loopAt === undefined ? {} : { loopAt: facts.loopAt }),
				}),
	};
}

/**
 * What is lost with the Agent of what is `held`, for the question its close
 * asks (`closingInterruptsNothing`): all but what whoever had it said keeps
 * and says again, and a wording nobody agreed to yet (`survives`).
 */
export function undeliveredOf(held: readonly PendingMessage[]): {
	readonly undelivered?: number;
} {
	const undelivered = held.filter(survives).length;
	return undelivered === 0 ? {} : { undelivered };
}

/** The first of DevHub's words whose wording is settled: what the Agent is to be told next. */
export function nextOfDevhubs(
	held: readonly PendingMessage[],
): PendingMessage | undefined {
	return held.find((each) => each.devhub !== undefined && !underReview(each));
}
