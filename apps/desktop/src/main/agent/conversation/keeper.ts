/**
 * What DevHub does with a conversation by itself, later: one keeper for each
 * (going on after a usage limit, a loop, a goal, compaction and sleep). A
 * keeper has its own memory of what it decided, looks at the conversation
 * whenever that moved on, and has its words said by the conversation's one
 * send (`OwnWords`), which asks it again as their turn comes.
 *
 * What was decided is a line of DevHub's own in the journal (`ownLines.ts`),
 * read back in its order after a restart of DevHub. There is one rule for a
 * line that could not be kept: what somebody asked for is not done, and they
 * are told (`RecordKeeper.asked`); what the keeper decided by itself stands,
 * and is said on the log (`KeeperPorts.note`).
 */

import type { Clock } from "../../../model/clock.js";
import type {
	ConversationEvent,
	Transcript,
} from "../../../model/conversation.js";
import type { OwnWords, HeldQueue } from "./heldQueue.js";
import type { OwnLine } from "./ownLines.js";

/** What every keeper is given of the conversation. */
export interface KeeperPorts {
	readonly clock: Clock;
	readonly transcript: () => Transcript;
	/** The journal is read as far as it was on attaching: what happens is now. */
	readonly live: () => boolean;
	/** Whether what DevHub says by itself, written now, would start a turn, a sleeping CLI woken for it included. */
	readonly free: () => boolean;
	/** Put what a keeper keeps in the transcript. */
	readonly show: (event: ConversationEvent) => void;
	/** Keep a line in the journal: it is there when this resolves. */
	readonly keep: (line: OwnLine) => Promise<void>;
	/** Keep a line nobody waits for; one that is not kept is said on the log. */
	readonly note: (line: OwnLine) => void;
	/** Have words said once their turn comes. */
	readonly say: HeldQueue["say"];
	/** Whose words wait for their turn, or are being written. */
	readonly saying: () => readonly OwnWords["origin"][];
}

/** Words a keeper has to say, before it is said whose they are. */
export type DueWords = Pick<OwnWords, "due" | "take">;

export abstract class Keeper {
	/** Whose words they are. */
	protected abstract readonly origin: OwnWords["origin"];
	/** The event that says in the transcript what it keeps: its own doing, and no news to it. */
	protected abstract readonly shows: ConversationEvent["type"] | undefined;
	/** Whether the conversation is followed: else nothing is timed, judged or said. */
	protected followed = true;

	constructor(protected readonly ports: KeeperPorts) {}

	/** The conversation moved on by `events`, all of what one line came to, or by something no event says. */
	follow(events: readonly ConversationEvent[]): void {
		if (events.length > 0 && events.every(({ type }) => type === this.shows))
			return;
		this.look(events);
	}

	/** Judge what is to be done now, after `events` or at a time of its own. */
	abstract look(events?: readonly ConversationEvent[]): void;

	/** Whether its words are on their way. */
	protected get saying(): boolean {
		return this.ports.saying().includes(this.origin);
	}

	/** Whether it is finding out what to say, or has set a time for it: the CLI is not put to sleep under it. Words on their way say so themselves (`KeeperPorts.saying`). */
	get busy(): boolean {
		return false;
	}

	/** When it has something to say by itself next, where only the time holds it: the CLI is not stopped just before. */
	get comesAt(): number | undefined {
		return undefined;
	}

	/** Have `words` said. Resolves once they were (true) or were not due any more; rejects when they could not be. */
	protected say(words: DueWords): Promise<boolean> {
		return new Promise((over, failed) => {
			this.ports.say({ ...words, origin: this.origin, over, failed });
		});
	}

	/** The program that ran the Agent ended: now, or as the journal is read back. */
	programGone(): void {}

	/** The conversation is no longer followed. What was decided is kept. */
	stop(): void {
		this.followed = false;
		this.halt();
	}

	/** It is followed again. */
	resume(): void {
		this.followed = true;
		this.look();
	}

	/** Call off what is timed or being found out. */
	protected abstract halt(): void;
}

/** A record of a `RecordKeeper`'s, as the journal keeps it: with it, what was set (none: it was put away). */
export interface KeptRecord {
	/** Its place among the Agent's: a later one stands. */
	readonly n: number;
}

/**
 * A keeper of one thing somebody set (`T`; none: it was put away), kept whole
 * on every change. The records are numbered: one read back that is not newer
 * than what is held changes nothing.
 */
export abstract class RecordKeeper<T> extends Keeper {
	#n = 0;
	#value: T | undefined;

	protected get value(): T | undefined {
		return this.#value;
	}

	/** The line that keeps `value` as the record `n`. */
	protected abstract line(n: number, value: T | undefined): OwnLine;

	/** Put it in the transcript as it is now. */
	protected abstract draw(): void;

	/** A record of the journal's, as it is read: whether it was news. */
	protected read(n: number, value: T | undefined): boolean {
		if (n <= this.#n) return false;
		this.#n = n;
		this.#value = value;
		this.draw();
		return true;
	}

	/** `value` from now on: the line that keeps it, for whoever writes it. */
	protected become(value: T | undefined): OwnLine {
		this.#n += 1;
		this.#value = value;
		this.draw();
		return this.line(this.#n, value);
	}

	/** The keeper's own decision. */
	protected decide(value: T | undefined): void {
		const line = this.become(value);
		if (this.ports.live()) this.ports.note(line);
	}

	/** What somebody asked for: kept when this resolves, and else not done. */
	protected async asked(value: T | undefined): Promise<void> {
		const before = this.#value;
		const line = this.become(value);
		try {
			await this.ports.keep(line);
		} catch (failure: unknown) {
			if (this.#value === value) {
				this.#value = before;
				this.draw();
			}
			throw failure;
		} finally {
			this.look();
		}
	}
}
