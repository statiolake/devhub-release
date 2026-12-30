/**
 * The messages a GUI Agent's conversation holds (`Transcript.pending`), the
 * person's and DevHub's, as `held-messages.json` keeps them across a restart of
 * DevHub (`docs/agent-gui.md`, "Messages that wait, and sending one into a
 * turn").
 *
 * One whose write had begun when DevHub ended is never written again by itself,
 * DevHub's own included: a message lost in silence and one sent twice are both
 * worse than a question the person can answer at a glance.
 */

import { eachRead } from "../../storage/jsonFile.js";
import { PROGRAM_GONE_WHY } from "../../../model/agentLoop.js";
import { type AgentId, readId } from "../../../model/ids.js";
import { isRecord } from "../../../model/record.js";
import {
	attachedImages,
	isInjectedOrigin,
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

/** One held message as the file has it, which only this module knows. */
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

/** What a message stands as whose write was not seen to end. */
const WRITE_UNFINISHED = { kind: "stands", failure: MAYBE_SENT } as const;

/** Its write was not answered (`write_unanswered`). */
export const UNANSWERED_WRITE = maybeSent(
	"このメッセージの書き込みに返事がなかったため",
);

/** Its write was done, and the Agent's program ended before saying it took it. */
export const ENDED_WRITE = maybeSent(
	`このメッセージを送った直後に${PROGRAM_GONE_WHY}`,
);

export const HELD_RECORDS: AgentRecordsKind<readonly PendingMessage[]> = {
	id: readId<AgentId>,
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
						? WRITE_UNFINISHED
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
	if (!isInjectedOrigin(origin))
		throw new RecordRefused(
			`a message of DevHub's held for ${agentId} does not say whose it is`,
		);
	return origin;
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
		beingWritten(each) ? { ...each, state: WRITE_UNFINISHED } : each,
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
