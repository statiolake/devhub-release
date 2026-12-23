/**
 * The calls the phones asked for, by the id each page gave its call
 * (`docs/web-ui.md`, "When the phone is out of touch").
 *
 * A phone's network loses answers as well as requests, and a page that got
 * no answer cannot tell which. So what it asked is held here while DevHub
 * works on it and for a while after: asked again, it is the same call, run
 * once, and its answer is the first one's. And an answer is never waited for
 * in silence: a call still being worked on (a dialog open on the desktop, a
 * slow machine) is answered as that within `CALL_HELD_MS`.
 */

import {
	CALL_HELD_MS,
	CALL_KEPT_MS,
	type CallAnswerWire,
	wireStringify,
} from "../../ipc/webWire.js";

/** An answer as it is sent: its status, and its body already JSON. */
export interface CallReply {
	readonly status: number;
	readonly body: string;
}

/** An answer larger than this is not kept once handed over: a transcript, a picture; only reads have them. */
const KEPT_EACH = 512 * 1024;
/** What the answers handed over and kept may come to; past it the oldest go. */
const KEPT_ALL = 4 * 1024 * 1024;
/** A page asks until `CALL_KEPT_MS` after it first did; its call is known a little longer. */
const KNOWN_MS = CALL_KEPT_MS + 60_000;

interface Asked {
	/** Absent once it was handed over and is too large, or too old, to keep. */
	reply: Promise<CallReply> | undefined;
	/** When it was answered; absent while DevHub works on it. */
	doneAt?: number;
	/** What keeping it costs, once it was handed over. */
	kept: number;
}

function state(
	of: Extract<CallAnswerWire, { readonly state: string }>["state"],
): CallReply {
	return {
		status: 200,
		body: wireStringify({ state: of } satisfies CallAnswerWire),
	};
}

export class AskedCalls {
	/** In the order they were asked. */
	readonly #asked = new Map<string, Asked>();
	readonly #now: () => number;
	readonly #heldMs: number;

	constructor(options: { now?: () => number; heldMs?: number } = {}) {
		this.#now = options.now ?? Date.now;
		this.#heldMs = options.heldMs ?? CALL_HELD_MS;
	}

	/**
	 * The answer to `id`, a call of the sign-in `owner`: `work`'s, begun now
	 * if this is the first DevHub hears of it. `work` never rejects: a refusal
	 * is a reply. Without `work`, the page asks only what became of it.
	 */
	async answer(
		owner: string,
		id: string,
		work?: () => Promise<CallReply>,
	): Promise<CallReply> {
		this.#forgetOld();
		const key = `${owner} ${id}`;
		let asked = this.#asked.get(key);
		if (asked === undefined) {
			if (work === undefined) return state("never-arrived");
			const begun: Asked = { reply: work(), kept: 0 };
			void begun.reply?.then(() => {
				begun.doneAt = this.#now();
			});
			this.#asked.set(key, begun);
			asked = begun;
		}
		if (asked.reply === undefined) return state("forgotten");
		let timer: ReturnType<typeof setTimeout> | undefined;
		const held = new Promise<undefined>((resolve) => {
			timer = setTimeout(() => {
				resolve(undefined);
			}, this.#heldMs);
		});
		const reply = await Promise.race([asked.reply, held]);
		clearTimeout(timer);
		if (reply === undefined) return state("working");
		this.#handedOver(asked, reply);
		return reply;
	}

	/** The answer is on its way to the page: kept, within what may be kept. */
	#handedOver(asked: Asked, reply: CallReply): void {
		asked.kept = reply.body.length;
		if (asked.kept > KEPT_EACH) forget(asked);
		let all = 0;
		for (const one of [...this.#asked.values()].reverse()) {
			all += one.kept;
			if (all > KEPT_ALL && one.kept > 0) forget(one);
		}
	}

	#forgetOld(): void {
		const now = this.#now();
		for (const [key, asked] of this.#asked)
			if (asked.doneAt !== undefined && now - asked.doneAt > KNOWN_MS)
				this.#asked.delete(key);
	}
}

/** Its answer goes; that it was done stays known. */
function forget(asked: Asked): void {
	asked.reply = undefined;
	asked.kept = 0;
}
