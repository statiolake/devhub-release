/**
 * The conservation of messages written, checked on a folded Transcript:
 * `Transcript.dropped` says the law. The adapters' property tests walk random
 * conversations and check it after every line, and that a replay of the same
 * lines folds to the same account.
 */
import { isDeepStrictEqual } from "node:util";
import { sendOf } from "../../../model/sendLedger.js";
import { TranscriptFold } from "../../../model/transcriptFold.js";
import type {
	ConversationEvent,
	Transcript,
} from "../../../model/conversation.js";

/**
 * `ids`: every message ever sending, and any the caller adds. `reused`: one
 * sending under the id of a message already answered or dropped.
 */
export class WrittenSends {
	readonly ids = new Set<string>();
	readonly reused: string[] = [];
	readonly #settled = new Set<string>();

	see(transcript: Transcript): void {
		for (const each of transcript.sending) {
			if (this.#settled.has(each.id)) this.reused.push(each.id);
			this.ids.add(each.id);
		}
		for (const each of transcript.dropped) this.#settled.add(each.send);
		for (const entry of transcript.entries)
			if (entry.kind === "turn-end")
				for (const send of entry.answers) this.#settled.add(send);
	}
}

export function conservationProblems(
	transcript: Transcript,
	written: ReadonlySet<string>,
): string[] {
	const problems: string[] = [];
	const sending = new Set(transcript.sending.map((each) => each.id));
	const dropped = new Set<string>();
	for (const each of transcript.dropped) {
		if (dropped.has(each.send)) problems.push(`${each.send} is dropped twice`);
		dropped.add(each.send);
	}
	const entered = new Set<string>();
	const answered = new Set<string>();
	for (const entry of transcript.entries) {
		if (entry.kind === "turn-end") {
			for (const send of entry.answers) {
				if (answered.has(send)) problems.push(`${send} is answered twice`);
				answered.add(send);
			}
			continue;
		}
		const send = sendOf(entry);
		if (send === undefined) continue;
		if (entered.has(send)) problems.push(`${send} is two entries`);
		entered.add(send);
	}
	for (const id of written) {
		const taken = entered.has(id) && !answered.has(id) && !dropped.has(id);
		const places = [
			sending.has(id),
			taken,
			answered.has(id),
			dropped.has(id),
		].filter(Boolean).length;
		if (places === 0) problems.push(`${id} is nowhere`);
		if (places > 1) problems.push(`${id} is in ${String(places)} places`);
		if (answered.has(id) && !entered.has(id))
			problems.push(`${id} is answered but no entry`);
	}
	for (const id of [...sending, ...dropped, ...entered, ...answered]) {
		if (!written.has(id)) problems.push(`${id} was never written`);
	}
	return problems;
}

/** What a replay must give again. */
export function sendAccount(transcript: Transcript): unknown {
	return {
		sending: transcript.sending.map((each) => each.id),
		entries: transcript.entries.flatMap((entry): unknown[] => {
			if (entry.kind === "turn-end") return [[entry.id, entry.answers]];
			const send = sendOf(entry);
			return send === undefined ? [] : [[entry.id, send]];
		}),
		dropped: transcript.dropped,
		turnOpen: transcript.turnOpen,
	};
}

/**
 * The page's fold, fed an adapter's events: its transcript must be the
 * adapter's.
 */
export class PageFold {
	readonly #fold = new TranscriptFold();

	take(step: { readonly events: readonly ConversationEvent[] }): void {
		for (const event of step.events) this.#fold.apply(event);
	}

	problems(adapterFold: TranscriptFold): string[] {
		const problems: string[] = [];
		if (!isDeepStrictEqual(this.#fold.current, adapterFold.current))
			problems.push(
				"the page's fold has another transcript than the adapter's",
			);
		return problems;
	}
}
