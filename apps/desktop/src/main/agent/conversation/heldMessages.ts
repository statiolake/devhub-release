/**
 * The person's messages a GUI Agent's conversation holds (`Transcript.pending`),
 * kept across a restart of DevHub.
 *
 * The composer lets go of the words once they are held, so a held message
 * only in memory would be gone, with nothing to say so, when DevHub quits.
 * Each Agent's held messages are a record in `held-messages.json` beside
 * `state.json` (`agentRecords.ts`): written on every change to them — one
 * held, changed, taken back, written — and read back when the Agent's
 * conversation is opened, which shows them held as before and writes each
 * once the Agent is idle.
 *
 * **Never written twice.** Before a held message is written to the CLI, its
 * record is marked `writing`, and only once the write is done does it go.
 * A record still marked when it is read back is one a DevHub that quit (or
 * crashed) may or may not have written. It is not written again by itself:
 * it is held with that said as its failure (`MAYBE_SENT`), so the person
 * reads the conversation and sends it again (Send now) or takes it back.
 * A message lost in silence and one sent twice are both worse than a
 * question the person can answer at a glance.
 *
 * Whether the person has a held message open to change (`editing`) is the
 * page's, and is not kept: after a restart none is.
 */

import {
	attachedImages,
	pendingId,
	type ImageRef,
	type PendingId,
	type PendingMessage,
} from "../../../model/conversation.js";
import { RecordRefused, type AgentRecordsKind } from "./agentRecords.js";

/** One held message as the file keeps it. */
export interface HeldRecord {
	readonly id: string;
	readonly text: string;
	readonly images: readonly ImageRef[];
	/** `PendingMessage.failure`. */
	readonly failure?: string;
	/** Its write to the CLI had begun and not been seen to end. */
	readonly writing?: true;
}

/** What a held message read back with its write unfinished is held saying. */
export const MAYBE_SENT =
	"DevHub stopped while it was writing this message to the Agent, so the Agent may already have it. Check the conversation, then send it again or remove it.";

export const HELD_RECORDS: AgentRecordsKind<readonly HeldRecord[]> = {
	key: "held",
	lost: "the messages each GUI Agent held for later are gone (their words are in the moved file)",
	decode: (value, agentId) => {
		if (!Array.isArray(value))
			throw new RecordRefused(`the held messages of ${agentId} are not a list`);
		return value.map((each: unknown, index): HeldRecord => {
			const record = each as Partial<Record<keyof HeldRecord, unknown>> | null;
			if (
				typeof record !== "object" ||
				record === null ||
				typeof record.id !== "string" ||
				typeof record.text !== "string" ||
				!(record.failure === undefined || typeof record.failure === "string") ||
				!(record.writing === undefined || record.writing === true)
			) {
				throw new RecordRefused(
					`held message ${String(index)} of ${agentId} is not an id, words, images and a state`,
				);
			}
			let images: readonly ImageRef[];
			try {
				images = attachedImages(record.images);
			} catch (error: unknown) {
				throw new RecordRefused(
					`held message ${String(index)} of ${agentId}: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
			return {
				id: record.id,
				text: record.text,
				images,
				...(record.failure === undefined ? {} : { failure: record.failure }),
				...(record.writing === undefined ? {} : { writing: true }),
			};
		});
	},
};

/** The held messages as the file is to keep them, `writing` the one being written. */
export function heldRecords(
	pending: readonly PendingMessage[],
	writing: PendingId | undefined,
): readonly HeldRecord[] {
	return pending.map((each) => ({
		id: each.id,
		text: each.text,
		images: each.images,
		...(each.failure === undefined ? {} : { failure: each.failure }),
		...(each.id === writing ? { writing: true as const } : {}),
	}));
}

/**
 * Held messages read back: as they were, but none open to change, and one
 * whose write was not seen to end held saying so (`MAYBE_SENT`).
 */
export function restoredHeld(
	records: readonly HeldRecord[],
): readonly PendingMessage[] {
	return records.map((each) => ({
		id: pendingId(each.id),
		text: each.text,
		images: each.images,
		failure: each.writing === true ? MAYBE_SENT : each.failure,
		editing: false,
	}));
}

/** Where a conversation keeps its held messages: what was kept, and how to keep them now. */
export interface HeldKeeping {
	/** The records kept when the conversation was opened. */
	readonly kept: readonly HeldRecord[];
	/**
	 * Keep these as the Agent's held messages, replacing what was kept;
	 * settles once they are on disk. Rejects when they could not be kept.
	 */
	keep(records: readonly HeldRecord[]): Promise<void>;
}

/** A conversation that keeps its held messages nowhere but in memory: a test's. */
export const HELD_IN_MEMORY: HeldKeeping = {
	kept: [],
	keep: () => Promise.resolve(),
};
