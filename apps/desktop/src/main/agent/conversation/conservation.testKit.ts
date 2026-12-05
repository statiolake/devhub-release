/**
 * The conservation of messages written, checked on a folded Transcript
 * (`Transcript.dropped`): each message DevHub wrote to the CLI is, at any
 * moment, exactly one of
 * - (a) sending;
 * - (b) taken: an entry no turn's end has answered yet;
 * - (c) answered by exactly one turn's end (`TurnEndEntry.answers`), as an
 *   entry;
 * - (d) dropped —
 * never nowhere, never two, and nothing is an entry, answered or dropped that
 * was never written. The adapters' property tests walk random conversations
 * and check it after every line, and check that a replay of the same lines
 * folds to the same account.
 */
import { isDeepStrictEqual } from "node:util";
import {
	sendOf,
	TranscriptFold,
	type ConversationEvent,
	type Transcript,
} from "../../../model/conversation.js";
import { sendAccountOf, type SendAccount } from "../../../model/sendLedger.js";

/**
 * The ids of the messages written: every one ever sending, and any the
 * caller adds. Each message written has an id no message written before it
 * had: one sending under the id of a message already answered or dropped is
 * a `reused` one.
 */
export class WrittenSends {
	readonly ids = new Set<string>();
	readonly reused: string[] = [];
	readonly #settled = new Set<string>();

	/** Note what `transcript` shows sending now, and what it settled. */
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

/** What the conservation law says is wrong of `transcript`, given every message `written`. */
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

/**
 * The account a replay must give again: what is sending, which entry each
 * message is, which turn answered what, what was dropped.
 */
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
 * Whether `fold`'s account, kept a step at a time (`SendLedger`), is the one
 * its transcript gives read whole (`sendAccountOf`): every settlement, the
 * messages taken in any order.
 */
export function ledgerProblems(fold: TranscriptFold): string[] {
	const plain = (account: SendAccount) => ({
		...account,
		taken: [...account.taken].sort(),
	});
	const kept = plain(fold.account());
	const whole = plain(sendAccountOf(fold.current));
	return isDeepStrictEqual(kept, whole)
		? []
		: [
				`the account kept, ${JSON.stringify(kept)}, is not the transcript's, ${JSON.stringify(whole)}`,
			];
}

/**
 * The conversation's fold (`ledger: false`: it keeps no account of the
 * messages DevHub wrote), fed every event of an adapter's steps: its
 * transcript is the adapter's own fold's, which keeps the one account.
 */
export class BareFold {
	readonly #fold = new TranscriptFold(undefined, { ledger: false });

	take(step: { readonly events: readonly ConversationEvent[] }): void {
		for (const event of step.events) this.#fold.apply(event);
	}

	problems(adapterFold: TranscriptFold): string[] {
		const problems: string[] = [];
		if (!isDeepStrictEqual(this.#fold.current, adapterFold.current))
			problems.push(
				"the fold that keeps no ledger has another transcript than the adapter's",
			);
		return problems;
	}
}

/** The fold an adapter keeps (its own, private): for `ledgerProblems`. */
export function foldOf(adapter: object): TranscriptFold {
	return (adapter as { readonly fold: TranscriptFold }).fold;
}

/** A small seeded generator, so a failing walk names its seed. */
export function seeded(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
		return state / 2_147_483_648;
	};
}
