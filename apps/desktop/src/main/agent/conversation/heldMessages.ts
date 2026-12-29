/**
 * The messages a GUI Agent's conversation holds (`Transcript.pending`), the
 * person's and DevHub's, kept across a restart of DevHub.
 *
 * Every message is held from the moment it is sent, one that goes at once
 * too, and the composer has let go of the words by then: a held message only
 * in memory would be gone, with nothing to say so, when DevHub quits.
 * Each Agent's held messages are a record in `held-messages.json` beside
 * `state.json` (`agentRecords.ts`): written on every change to them — one
 * held, changed, taken back, written — and read back when the Agent's
 * conversation is opened, which shows them held as before and writes each
 * once the Agent is idle.
 *
 * **Never written twice.** Before a held message is written to the CLI, its
 * record says its write has begun (`writing`), and only once the write is done
 * does it go. A record that still says so when it is read back
 * (`writesLeft`) is one a DevHub that quit (or crashed) may or may not have
 * written. It is not written again by itself:
 * it is held with that said as its failure (`MAYBE_SENT`), so the person
 * reads the conversation and sends it again (Send now) or takes it back.
 * A message lost in silence and one sent twice are both worse than a
 * question the person can answer at a glance. It is so of DevHub's messages
 * too: nobody but a reader of the conversation knows whether it arrived.
 *
 * **Not everything held is on disk** (`survives`): a message whose owner says
 * it again after a restart (`DevhubWords.owned`) would be said twice, and one
 * whose wording is under review is the sheet's, which a restart closes. Main
 * holds them all the same, in memory: the engine that ran the conversation can
 * end without DevHub ending.
 *
 * Whether the person has a held message open to change is the page's, and is
 * not kept, nor that one is on its way before its write begins (`toKeep`):
 * after a restart it is what it was before.
 *
 * How the file has a message (`StoredMessage`) is known here alone.
 */

import { eachRead } from "../../storage/jsonFile.js";
import { agentIdWritten } from "../../../model/ids.js";
import type { AgentId } from "../../../model/ids.js";
import { isRecord } from "../../../model/record.js";
import {
	attachedImages,
	INJECTED_ORIGINS,
	pendingId,
	heldFailure,
	standsHeld,
	underReview,
	waitsFor,
	WAITING,
	type SentImage,
	type InjectedOrigin,
	type PendingId,
	type PendingMessage,
} from "../../../model/conversation.js";
import { failureText } from "../../../model/failure.js";
import {
	RecordRefused,
	type AgentRecordsKind,
	WORDS_KEPT,
} from "./agentRecords.js";

/** One held message as the file has it. */
interface StoredMessage extends Pick<PendingMessage, "id" | "text" | "images"> {
	/** Why it did not go: it stands. */
	readonly failure?: string;
	/** Its write to the CLI had begun and not been seen to end. */
	readonly writing?: true;
	/** Whose of DevHub's it is; absent: it is the person's. */
	readonly devhub?: { readonly origin: InjectedOrigin };
}

/** Whether a restart of DevHub is to find `message` held: what is on disk of the messages. */
export function survives(message: PendingMessage): boolean {
	return message.devhub?.owned !== true && !underReview(message);
}

/**
 * What a held message is held saying when nothing tells whether the CLI has
 * it, `because` being why: only the person can decide, from the conversation.
 */
function maybeSent(because: string): string {
	return `${because}、エージェントはもう受け取っているかもしれません。会話を確かめてから、送り直すか取り除いてください。`;
}

/** Read back with its write unfinished. */
export const MAYBE_SENT = maybeSent(
	"このメッセージをエージェントに書き込んでいる途中で DevHub が止まったため",
);

/** Its write was not answered (`write_unanswered`). */
export const UNANSWERED_WRITE = maybeSent(
	"このメッセージの書き込みに返事がなかったため",
);

/** Its write was done, and the Agent's program ended before saying it took it. */
export const ENDED_WRITE = maybeSent(
	"このメッセージを送った直後にエージェントのプログラムが終了したため",
);

export const HELD_RECORDS: AgentRecordsKind<readonly PendingMessage[]> = {
	id: agentIdWritten,
	written: (id) => id,
	key: "held",
	called: "エージェントに送るために預かっていたメッセージ",
	lost: `各 GUI エージェントが後で送るために預かっていたメッセージは送りません${WORDS_KEPT}`,
	decode: (value, agentId, leaveOut) => {
		if (!Array.isArray(value))
			throw new RecordRefused(`the held messages of ${agentId} are not a list`);
		const named = ([index]: [number, unknown]) =>
			`エージェント ${agentId} に送るために預かっていた ${String(index + 1)} 件目のメッセージ`;
		return eachRead(value.entries(), leaveOut, named, ([index, each]) => {
			const record = each as Partial<
				Record<keyof StoredMessage, unknown>
			> | null;
			if (
				!isRecord(record) ||
				typeof record.id !== "string" ||
				typeof record.text !== "string" ||
				!(record.failure === undefined || typeof record.failure === "string") ||
				!(record.writing === undefined || record.writing === true)
			) {
				throw new RecordRefused(
					`held message ${String(index)} of ${agentId} is not an id, words, images and a state`,
				);
			}
			let images: readonly SentImage[];
			try {
				images = attachedImages(record.images);
			} catch (error: unknown) {
				throw new RecordRefused(
					`held message ${String(index)} of ${agentId}: ${failureText(error)}`,
				);
			}
			return {
				id: pendingId(record.id),
				text: record.text,
				images,
				state:
					record.writing === true
						? { kind: "stands", failure: MAYBE_SENT }
						: record.failure === undefined
							? WAITING
							: { kind: "stands", failure: record.failure },
				...(record.devhub === undefined
					? {}
					: { devhub: { origin: devhubOrigin(record.devhub, agentId) } }),
			};
		});
	},
	// One tried again by itself is read back as one never tried.
	encode: (messages) =>
		messages.map((message): StoredMessage => {
			const { id, text, images, devhub } = message;
			return {
				id,
				text,
				images,
				...(standsHeld(message) ? { failure: heldFailure(message)! } : {}),
				...(beingWritten(message) ? { writing: true } : {}),
				...(devhub === undefined ? {} : { devhub: { origin: devhub.origin } }),
			};
		}),
};

/** Whose of DevHub's a message on disk is: all there is to say of one that survives. */
function devhubOrigin(value: unknown, agentId: AgentId): InjectedOrigin {
	const { origin } = (value ?? {}) as { readonly origin?: unknown };
	const found = INJECTED_ORIGINS.find((each) => each === origin);
	if (found === undefined)
		throw new RecordRefused(
			`a message of DevHub's held for ${agentId} does not say whose it is`,
		);
	return found;
}

/** Its write has begun and is not seen to have ended: it may have arrived. */
export function beingWritten({ state }: PendingMessage): boolean {
	return state.kind === "going" && state.writing;
}

/** `messages` as they are to be kept: nobody at one of them, but the write that has begun. */
export function toKeep(
	messages: readonly PendingMessage[],
): readonly PendingMessage[] {
	return messages.map((each) =>
		beingWritten(each) ? each : { ...each, state: waitsFor(each) },
	);
}

/**
 * `messages` whose conversation is gone, for the next one to hold: one whose
 * write was not seen to end stands, saying so (`MAYBE_SENT`).
 */
export function writesLeft(
	messages: readonly PendingMessage[],
): readonly PendingMessage[] {
	if (!messages.some(beingWritten)) return messages;
	return messages.map((each) =>
		beingWritten(each)
			? { ...each, state: { kind: "stands", failure: MAYBE_SENT } }
			: each,
	);
}

/**
 * `held` with `message` in its place: the person's before DevHub's, each
 * behind those of its kind but the ones `later` than it (none, when it is new).
 */
export function withGiven(
	held: readonly PendingMessage[],
	message: PendingMessage,
	later: (each: PendingMessage) => boolean = () => false,
): readonly PendingMessage[] {
	const at = held.findIndex((each) =>
		(each.devhub === undefined) === (message.devhub === undefined)
			? later(each)
			: message.devhub === undefined,
	);
	return at === -1
		? [...held, message]
		: [...held.slice(0, at), message, ...held.slice(at)];
}

/** DevHub's words for an Agent, first said or as agreed to, are some. */
export function refuseEmpty(text: string): void {
	if (text.trim() === "") throw new Error("an Agent cannot be sent empty text");
}

/**
 * `held` with DevHub's words `id`, which were under review, agreed to as
 * `text`; undefined: none such is held.
 */
export function withAgreed(
	held: readonly PendingMessage[],
	id: PendingId,
	text: string,
): readonly PendingMessage[] | undefined {
	const agreed = held.find((each) => each.id === id && underReview(each));
	if (agreed === undefined) return undefined;
	refuseEmpty(text);
	return held.map((each) =>
		each === agreed ? { ...each, text, state: WAITING } : each,
	);
}

/** A message let go of the list. */
export interface LetGoMessage {
	readonly id: PendingId;
	/** It was written to the CLI, this being the conversation's count after it (`WriteReceipt`); absent: it was taken back. */
	readonly written?: number;
}

/** Where a conversation keeps its held messages: what was kept, and how to keep them now. */
export interface HeldKeeping {
	/** What was kept when the conversation was opened: none of it being written (`writesLeft`). */
	readonly kept: readonly PendingMessage[];
	/**
	 * Keep these as the Agent's held messages, `gone` having been let go since
	 * what was kept; settles once they are on disk. Rejects when they could
	 * not be kept. What is written went first: the conversation reads as
	 * having written it before it is asked to be let go.
	 */
	keep(
		messages: readonly PendingMessage[],
		gone: readonly LetGoMessage[],
	): Promise<void>;
}
