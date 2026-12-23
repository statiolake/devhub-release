/**
 * The messages a conversation holds (`Transcript.pending`): changed,
 * kept on disk, shown and written, each once. What a held message is and why
 * is `conversation.ts`'s to say ("The messages, held"); when nothing
 * is in the way of one is the conversation's to judge (`HeldPorts.clear`).
 *
 * There is one order, the list's own: the person's first, then DevHub's, each
 * as they came. One that stands (its write failed, or may have been done) or
 * is open to be changed holds what is behind it.
 *
 * Every change is kept before it is shown. The changes have an order of their
 * own, not the turnstile's: a write or a wake takes as long as the machine
 * does, and one sent, changed or taken back meanwhile waits for neither.
 *
 * What DevHub has to say by itself (`OwnWords`: a goal's next words, a loop's,
 * the ones that go on after a stop) waits here too, behind the messages, in
 * the order it came to be due. It is no message: whoever has it said decides
 * what it says as it is written, keeps it across a restart, and lets it go
 * when it is no longer due.
 */

import type { Clock } from "../../../model/clock.js";
import {
	standsHeld,
	waitsFor,
	WAITING,
	type HeldEditor,
	type HeldState,
	type WaitingState,
	type PendingId,
	type PendingMessage,
	type RemovedPending,
	type SentOrigin,
} from "../../../model/conversation.js";
import { failureText } from "../../../model/failure.js";
import { failureReason } from "../../failureReason.js";
import { DueTimer } from "./dueSend.js";
import { ConversationRefused } from "./failures.js";
import {
	toKeep,
	UNANSWERED_WRITE,
	withAgreed,
	withGiven,
	type HeldKeeping,
} from "./heldMessages.js";
import { HostLinkFailure } from "./hostFailure.js";
import type { OwnLine } from "./ownLines.js";
import { Turnstile } from "./turnstile.js";

/** What the held messages need of their conversation. */
export interface HeldPorts {
	/** The held messages as the transcript has them now. */
	readonly pending: () => readonly PendingMessage[];
	readonly show: (pending: readonly PendingMessage[]) => void;
	/** Nothing of the conversation's is in the way of `message`: it is written, or its CLI woken for it. */
	readonly clear: (message: PendingMessage) => boolean;
	/** Write the message to the CLI: what it is sending as, unless it has taken it already (`SendingMessage.id`). */
	readonly write: (message: PendingMessage) => Promise<string | undefined>;
	/** How much is written to the conversation now (`WriteReceipt.written`). */
	readonly count: () => number;
	/** Judge again what goes: a message that is tried again is due. */
	readonly look: () => void;
	readonly clock: Clock;
	/** Nothing of the conversation's, nor a held message, is in the way of DevHub's own words. */
	readonly clearForOwn: () => boolean;
	/** Write DevHub's own words to the CLI, what is to be kept of them first. */
	readonly writeOwn: (
		words: OwnWords,
		said: WrittenWords,
	) => Promise<string | undefined>;
}

/** Words as they are written, and the line to keep in the journal before them. */
export interface WrittenWords {
	readonly text: string;
	readonly own?: OwnLine;
	/** What a CLI's refusal of them comes to; none: they go only to a CLI that refuses none. */
	readonly refusal?: AfterRefusal;
}

/** What becomes of DevHub's own words that the CLI refused once written (`HeldQueue.refused`). */
export interface AfterRefusal {
	/** Whether they are still to be said, asked as their turn comes again. */
	readonly again: () => boolean;
	/** They are said no more, for `why`: said where whoever had them said is shown. */
	readonly stands: (why: string) => void;
}

/** What DevHub says to the Agent by itself. */
export interface OwnWords {
	readonly origin: Extract<
		SentOrigin,
		"after-limit" | "after-stop" | "auto-compact" | "goal" | "loop"
	>;
	/** Their turn has come: whether they are still to be said, asked before the CLI is woken for them. */
	readonly due: () => boolean;
	/** What they say, as they are written; nothing: they are not due after all. */
	readonly take: () => WrittenWords | undefined;
	/** Once: they were written, or were not due any more. */
	readonly over: (written: boolean) => void;
	/** Once, instead: they could not be written, for `failure`. They are not tried again here. */
	readonly failed: (failure: HostLinkFailure | ConversationRefused) => void;
}

/** How long after it was refused a message is tried again by itself. */
export const RESAY_MS = 5_000;

/** A change to the held messages, of what they are when it is made. */
type HeldChange = (
	pending: readonly PendingMessage[],
) => readonly PendingMessage[];

function withState(
	pending: readonly PendingMessage[],
	id: PendingId,
	state: HeldState,
): readonly PendingMessage[] {
	return pending.map((each) => (each.id === id ? { ...each, state } : each));
}

/** The ones `by` has open to change that `which` picks are not any more. */
function withClosed(
	pending: readonly PendingMessage[],
	by: HeldEditor,
	which: (message: PendingMessage) => boolean = () => true,
): readonly PendingMessage[] {
	const open = (each: PendingMessage) =>
		each.state.kind === "open" && each.state.by === by && which(each);
	return pending.some(open)
		? pending.map((each) =>
				open(each) ? { ...each, state: waitsFor(each) } : each,
			)
		: pending;
}

/** `id` did not go, for `failure`: `again`, and it is DevHub's, it is tried again by itself. */
function withFailure(
	pending: readonly PendingMessage[],
	id: PendingId,
	failure: string,
	again: boolean,
): readonly PendingMessage[] {
	return pending.map((each) => {
		if (each.id !== id) return each;
		const kind = again && each.devhub !== undefined ? "again" : "stands";
		const from: WaitingState = { kind, failure };
		// The person who has it open goes on with their change.
		const state: HeldState =
			each.state.kind === "open" ? { ...each.state, from } : from;
		return { ...each, state };
	});
}

/** Why one is not written now, whoever says so. */
const NOT_NOW = {
	open: "そのメッセージは編集中です。先に保存するか取り消してください。",
	review:
		"そのメッセージの文面はまだ確認されていません。先に文面を確認してください。",
} as const;

export class HeldQueue {
	readonly #ports: HeldPorts;
	/** Where they are kept across a restart of DevHub (`heldMessages.ts`). */
	readonly #keeping: HeldKeeping;
	/** What was last kept of them: a change that keeps the same is not written. */
	#kept: readonly PendingMessage[];
	/** The ones written since, each with the count after it (`LetGo.written`). */
	readonly #letGo = new Map<PendingId, number>();
	/** The one being written to the CLI now: kept marked so until its write is over. */
	#writing: PendingId | undefined;
	/** The ones the person said to send now, until each has gone or failed. */
	readonly #sendingNow = new Map<PendingId, Promise<void>>();
	/** How many writes had begun, of any message, as the last of each did. */
	readonly #tries = new Map<PendingId, number>();
	#writes = 0;
	/** The ones written that the CLI has not said it took, by what each is sending as. */
	readonly #written = new Map<string, PendingMessage>();
	/** As `#written`, of DevHub's own words. */
	readonly #writtenOwn = new Map<
		string,
		{ readonly words: OwnWords; readonly said: WrittenWords }
	>();
	/** DevHub's own words the CLI refused since a turn last ended, held again. */
	#refusedOwn: OwnWords | undefined;
	/** The ones the CLI refused since a turn last ended (`refused`). */
	readonly #refused = new Set<PendingId>();
	/** The ids of the messages this conversation has been given, held still or not: one is held once. */
	readonly #taken: Set<string>;
	/** The changes, one after another. */
	readonly #changes = new Turnstile();
	/** What DevHub has to say by itself, in the order it came to be due. */
	#own: readonly OwnWords[] = [];
	/** Armed while one that was refused waits to be tried again by itself. */
	readonly #retry: DueTimer;
	/** Armed while what became of one is not on disk (`#keepSo`). */
	readonly #rekeep: DueTimer;
	#ended = false;

	constructor(keeping: HeldKeeping, ports: HeldPorts) {
		this.#retry = new DueTimer(ports.clock, () => {
			this.#retry.disarm();
			ports.look();
		});
		this.#rekeep = new DueTimer(ports.clock, () => void this.#keepSo());
		this.#ports = ports;
		this.#keeping = keeping;
		this.#kept = keeping.kept;
		this.#taken = new Set(keeping.kept.map((each) => each.id));
	}

	/**
	 * Hold a message: on disk and shown once this resolves.
	 * One already taken under its id is not taken again. `first` is said in
	 * the same step, before it, and refuses it by throwing; `receipt` is read
	 * in it, once the message is shown.
	 */
	take<T>(
		message: PendingMessage,
		first: () => void,
		receipt: () => T,
	): Promise<T> {
		return this.#changes.run(async () => {
			first();
			if (!this.#taken.has(message.id)) {
				await this.#change((pending) => withGiven(pending, message));
				this.#taken.add(message.id);
			}
			return receipt();
		});
	}

	/**
	 * Hold a message that is kept already (`HeldRecord.say`): shown once this
	 * resolves. `first` is said in the same step, before it.
	 */
	given(message: PendingMessage, first: () => void): Promise<void> {
		return this.#changes.run(async () => {
			if (this.#taken.has(message.id)) return;
			this.#taken.add(message.id);
			first();
			this.#kept = withGiven(this.#kept, message);
			this.#show((pending) => withGiven(pending, message));
		});
	}

	/** Hold `messages` ahead of the others: written, and not seen to be taken. */
	takeBack(messages: readonly PendingMessage[]): Promise<void> {
		return this.#hold((pending) => [...messages, ...pending]);
	}

	/** The person opened one to change it, as `by`: one another had open is `by`'s from here on. */
	startEditing(id: PendingId, by: HeldEditor): Promise<void> {
		return this.#hold((pending) => {
			this.#refuseIfDevhubs(id);
			this.#changeable(id);
			const from = waitsFor(this.#held(id));
			return withState(pending, id, { kind: "open", by, from });
		});
	}

	/** Its words changed: it may be written again. */
	edit(id: PendingId, text: string): Promise<void> {
		return this.#hold((pending) => {
			this.#refuseIfDevhubs(id);
			this.#changeable(id);
			return pending.map((each) =>
				each.id === id ? { ...each, text, state: WAITING } : each,
			);
		});
	}

	/** `by` gave up changing it; one it does not have open is left as it is. */
	stopEditing(id: PendingId, by: HeldEditor): Promise<void> {
		return this.#hold((pending) =>
			withClosed(pending, by, (each) => each.id === id),
		);
	}

	/** `by` is changing none. */
	stopEditingAll(by: HeldEditor): Promise<void> {
		return this.#hold((pending) => withClosed(pending, by));
	}

	/** The person takes one back: it is never written, unless they put it back. */
	remove(id: PendingId): Promise<RemovedPending> {
		return this.#changes.run(async () => {
			this.#changeable(id);
			const pending = this.#ports.pending();
			const at = pending.findIndex((each) => each.id === id);
			const removed = { message: pending[at]!, before: pending[at + 1]?.id };
			await this.#change((now) => now.filter((each) => each.id !== id));
			return removed;
		});
	}

	/**
	 * One that was taken back waits again, as it did: before the one it stood
	 * before, or behind the person's others where that one has gone. It goes
	 * when its turn comes, which may be now.
	 */
	async putBack({ message, before }: RemovedPending): Promise<void> {
		const again = { ...message, state: waitsFor(message) };
		await this.#hold((pending) => {
			if (pending.some((each) => each.id === again.id)) return pending;
			const at = pending.findIndex((each) => each.id === before);
			return at === -1
				? withGiven(pending, again)
				: [...pending.slice(0, at), again, ...pending.slice(at)];
		});
	}

	/**
	 * Whoever had DevHub's message `id` said takes it back: whether it was
	 * still held, and not being written. One that may have been sent is taken
	 * back as well: they are done with it.
	 */
	withdraw(id: PendingId): Promise<boolean> {
		return this.#changes.run(async () => {
			if (this.#find(id) === undefined || this.#writing === id) return false;
			await this.#change((pending) => pending.filter((each) => each.id !== id));
			return true;
		});
	}

	/** The person agreed to the wording of one under review, as `text`: whether it was still held. */
	agree(id: PendingId, text: string): Promise<boolean> {
		return this.#changes.run(async () => {
			if (this.#find(id)?.state.kind !== "review") return false;
			await this.#change((pending) => withAgreed(pending, id, text));
			return true;
		});
	}

	/** Let go of one whose failure its sender is told. */
	drop(id: PendingId): Promise<void> {
		return this.#hold((pending) => pending.filter((each) => each.id !== id));
	}

	/**
	 * The person said to send this one now, and `send` does. It is on its way,
	 * and shown so, from here on; asked again meanwhile, it is the same
	 * sending. A write of it that goes on now, or begins before `send` has
	 * its turn, is that sending too (`tried`): written again after one that
	 * was not answered, it could arrive twice.
	 */
	async now(
		id: PendingId,
		send: (tried: () => boolean) => Promise<void>,
	): Promise<void> {
		const under = this.#sendingNow.get(id);
		if (under !== undefined) return under;
		this.refuseNow(id);
		const tries = this.#writing === id ? undefined : (this.#tries.get(id) ?? 0);
		const tried = () => (this.#tries.get(id) ?? 0) !== tries;
		const sending = send(tried).finally(() => {
			this.#sendingNow.delete(id);
			this.sayOnItsWay();
		});
		this.#sendingNow.set(id, sending);
		this.sayOnItsWay();
		return sending;
	}

	/** One that waits for the person's word on it is not written now (`goesNow`). */
	refuseNow(id: PendingId): void {
		const { kind } = this.#held(id).state;
		if (kind === "open" || kind === "review")
			throw new ConversationRefused(NOT_NOW[kind]);
	}

	#find(id: PendingId): PendingMessage | undefined {
		return this.#ports.pending().find((each) => each.id === id);
	}

	#held(id: PendingId): PendingMessage {
		const found = this.#find(id);
		if (found === undefined) {
			throw new ConversationRefused(
				"そのメッセージはもう待っていません。送られたか、取り下げられました。",
			);
		}
		return found;
	}

	#refuseIfDevhubs(id: PendingId): void {
		if (this.#held(id).devhub !== undefined) {
			throw new ConversationRefused(
				"そのメッセージは DevHub が送るものなので、変えられません。要らなければ取り除いてください。",
			);
		}
	}

	/** One the person can still change or take back: one not being written. */
	#changeable(id: PendingId): void {
		this.#held(id);
		if (this.#writing === id) {
			throw new ConversationRefused(
				"そのメッセージは今エージェントに送っているところなので、変えることも取り除くこともできません。送れなかったときは理由と一緒にここに残るので、そのときに編集か削除をしてください。",
			);
		}
	}

	/**
	 * Inside the conversation's turnstile only: write one and let it go, or
	 * keep it held with the reason its write failed, which it shows. That is
	 * the one place a held message's failure is reported. It is kept marked as
	 * being written before the write, and let go only after it
	 * (`heldMessages.ts`): never written twice. One taken back or opened to
	 * be changed before its write began is left as it is.
	 */
	async write(id: PendingId): Promise<void> {
		const message = await this.#changes.run(async () => {
			const found = this.#find(id);
			if (
				found === undefined ||
				found.state.kind === "open" ||
				found.state.kind === "review"
			)
				return undefined;
			this.#writing = id;
			this.#writes += 1;
			this.#tries.set(id, this.#writes);
			this.sayOnItsWay();
			try {
				await this.#keep(this.#ports.pending());
			} catch (error: unknown) {
				// Written without the mark, a restart could write it again.
				this.#writing = undefined;
				this.#tryAgain(found);
				this.#show((pending) =>
					withFailure(
						pending,
						id,
						`DevHub が送る前の控えを保存できなかったため、まだ送っていません: ${failureReason(error, "a held message was not written down")}`,
						true,
					),
				);
				return undefined;
			}
			return found;
		});
		if (message === undefined) return;
		let send: string | undefined;
		try {
			send = await this.#ports.write(message);
		} catch (error: unknown) {
			this.#writing = undefined;
			if (!(error instanceof HostLinkFailure)) throw error;
			const unanswered = error.code === "write_unanswered";
			await this.fail(
				id,
				unanswered ? UNANSWERED_WRITE : error.shown,
				error,
				!unanswered,
			);
			return;
		}
		// Let go in the same step as the adapter's word that it is sending: it
		// is never shown twice. What is kept follows.
		this.#writing = undefined;
		if (send !== undefined) this.#written.set(send, message);
		this.#letGo.set(id, this.#ports.count());
		this.#show((pending) => pending.filter((each) => each.id !== id));
		await this.#keepSo();
	}

	/**
	 * One did not go, and why: it waits for the person, but for DevHub's that
	 * did not arrive (`again`), which is tried again by itself. It says so from
	 * this very step on, in whatever is kept next: one kept as neither being
	 * written nor failed would be written again by a restart.
	 */
	async fail(
		id: PendingId,
		failure: string,
		cause: HostLinkFailure,
		again = true,
	): Promise<void> {
		console.error("[devhub] a held message was not sent:", failureText(cause));
		const message = this.#find(id);
		if (again && message !== undefined) this.#tryAgain(message);
		this.#show((pending) => withFailure(pending, id, failure, again));
		await this.#keepSo();
	}

	/** What is still sending is `sends`: the CLI took the others, or never will. */
	stillSending(sends: readonly { readonly id: string }[]): void {
		for (const send of this.#written.keys())
			if (!sends.some((each) => each.id === send)) this.#written.delete(send);
		for (const send of this.#writtenOwn.keys())
			if (!sends.some((each) => each.id === send))
				this.#writtenOwn.delete(send);
	}

	/**
	 * The CLI refused the messages sent as `sends`, for `why`: they did not
	 * arrive, so each is held again in its place, and goes by itself. A CLI
	 * refuses what comes in a turn it began by itself that takes no words
	 * (Codex's compaction, its review), and may do so before it says that the
	 * turn began: so one goes once a turn has ended, or `RESAY_MS` has passed,
	 * with the Agent idle. Refused again with no turn ended in between, the
	 * turn was not why: it stands, saying `why`, until the person decides.
	 * DevHub's own words go by the same rule, in front of what else it has to
	 * say by itself, while they are still to be said (`AfterRefusal`).
	 */
	async refused(sends: readonly string[], why: string): Promise<void> {
		for (const send of sends) this.#ownRefused(send, why);
		const back = sends.flatMap((send) => this.#written.get(send) ?? []);
		if (back.length === 0) return;
		for (const send of sends) this.#written.delete(send);
		for (const { id, devhub, ...message } of back) {
			const stands = this.#refused.has(id);
			if (stands) this.#refused.delete(id);
			else {
				this.#refused.add(id);
				this.#retry.arm(this.#ports.clock.now() + RESAY_MS);
			}
			this.#show((pending) =>
				this.#withBack(pending, {
					...message,
					id,
					state: stands ? { kind: "stands", failure: why } : WAITING,
					// Whoever had it said was told it was written, and is done with it.
					...(devhub === undefined
						? {}
						: { devhub: { origin: devhub.origin } }),
				}),
			);
		}
		await this.#keepSo();
	}

	#ownRefused(send: string, why: string): void {
		const written = this.#writtenOwn.get(send);
		this.#writtenOwn.delete(send);
		if (written?.said.refusal === undefined) return;
		const { words, said } = written;
		const { again, stands } = written.said.refusal;
		if (words === this.#refusedOwn) {
			this.#refusedOwn = undefined;
			return stands(why);
		}
		// What is kept of them was, as they were first written.
		const back: OwnWords = {
			origin: words.origin,
			due: again,
			take: () =>
				again() ? { text: said.text, refusal: said.refusal! } : undefined,
			over: () => undefined,
			failed: (failure) =>
				stands(
					failure instanceof HostLinkFailure ? failure.shown : failure.message,
				),
		};
		this.#refusedOwn = back;
		this.#own = [back, ...this.#own];
		this.#retry.arm(this.#ports.clock.now() + RESAY_MS);
	}

	/** `pending` with `message` in its place: before every one of its kind (`withGiven`) but those written before it was. */
	#withBack(
		pending: readonly PendingMessage[],
		message: PendingMessage,
	): readonly PendingMessage[] {
		const order = (each: PendingMessage) =>
			this.#tries.get(each.id) ?? Number.POSITIVE_INFINITY;
		const at = pending.findIndex((each) =>
			message.devhub === undefined
				? each.devhub !== undefined || order(each) > order(message)
				: each.devhub !== undefined && order(each) > order(message),
		);
		return at === -1
			? [...pending, message]
			: [...pending.slice(0, at), message, ...pending.slice(at)];
	}

	/** A turn ended: what was refused before may go now. */
	turnEnded(): void {
		this.#refused.clear();
		this.#refusedOwn = undefined;
	}

	/** Before its failure is shown: one of DevHub's is tried again, not at once. */
	#tryAgain({ devhub }: PendingMessage): void {
		if (devhub !== undefined)
			this.#retry.arm(this.#ports.clock.now() + RESAY_MS);
	}

	/** DevHub has `words` to say by itself: written when their turn comes (`nextOwn`). */
	say(words: OwnWords): void {
		this.#own = [...this.#own, words];
	}

	/** Whose words DevHub has to say by itself. */
	get saying(): readonly OwnWords["origin"][] {
		return this.#own.map((each) => each.origin);
	}

	/** DevHub's own words to write next, or to wake the CLI for. The held messages go before them (`next`). */
	get nextOwn(): OwnWords | undefined {
		const next = this.#own[0];
		if (next === this.#refusedOwn && this.#retry.at !== undefined)
			return undefined;
		return this.#writing === undefined && this.#ports.clearForOwn()
			? next
			: undefined;
	}

	/** Let go of `words`: they are said no more. */
	letGo(
		words: OwnWords,
		failure?: HostLinkFailure | ConversationRefused,
	): void {
		if (!this.#own.includes(words)) return;
		this.#own = this.#own.filter((each) => each !== words);
		if (failure === undefined) words.over(false);
		else words.failed(failure);
	}

	/** None of DevHub's own words can be said: the CLI did not start. */
	failOwn(failure: ConversationRefused): void {
		for (const each of this.#own) this.letGo(each, failure);
	}

	/** Inside the conversation's turnstile only: write DevHub's own `words`, if they are still due. */
	async writeOwn(words: OwnWords): Promise<void> {
		const said = words.take();
		if (said === undefined) return this.letGo(words);
		let send: string | undefined;
		try {
			send = await this.#ports.writeOwn(words, said);
		} catch (error: unknown) {
			if (!(error instanceof HostLinkFailure)) throw error;
			return this.letGo(words, error);
		}
		if (send !== undefined) this.#writtenOwn.set(send, { words, said });
		this.#own = this.#own.filter((each) => each !== words);
		words.over(true);
	}

	/** The conversation is no longer followed: nothing is tried again. */
	stop(): void {
		this.#retry.disarm();
	}

	/** The conversation is over, and with it what keeps them. */
	end(): void {
		this.stop();
		this.#ended = true;
		this.#rekeep.disarm();
	}

	/** Change them, in their order of changes. */
	#hold(change: HeldChange): Promise<void> {
		return this.#changes.run(() => this.#change(change));
	}

	/**
	 * In the order of changes only: changed, kept on disk first and shown
	 * after. A change that could not be kept rejects and is not made.
	 */
	async #change(change: HeldChange): Promise<void> {
		await this.#keep(change(this.#ports.pending()));
		// Of what they are by now: one whose write ended meanwhile is gone.
		this.#show(change);
	}

	/** Show them as `change` leaves them, each saying whether it is on its way. */
	#show(change: HeldChange): void {
		const pending = this.#ports.pending();
		const next = this.#withOnItsWay(change(pending));
		if (next !== pending) this.#ports.show(next);
	}

	/** What is on its way may have changed: said, if it did. */
	sayOnItsWay(): void {
		this.#show((pending) => pending);
	}

	#withOnItsWay(pending: readonly PendingMessage[]): readonly PendingMessage[] {
		const next = this.#onItsWay(pending);
		const said = (each: PendingMessage): HeldState => {
			const { id, state } = each;
			const goes = id === next || this.#sendingNow.has(id);
			if (state.kind === "open" || !goes)
				return state.kind === "going" ? state.from : state;
			const writing = id === this.#writing;
			return state.kind === "going" && state.writing === writing
				? state
				: { kind: "going", writing, from: waitsFor(each) };
		};
		return pending.every((each) => said(each) === each.state)
			? pending
			: pending.map((each) => ({ ...each, state: said(each) }));
	}

	/**
	 * Keep what has become of them already: a write done, failed or refused is
	 * so whether it is on disk or not. One that could not be kept is said on
	 * the log and kept a while later, or with the next change. A restart
	 * meanwhile finds the message as before its write, marked as being
	 * written: held, and never written again by itself (`writesLeft`).
	 */
	async #keepSo(): Promise<void> {
		this.#rekeep.disarm();
		try {
			await this.#changes.run(() => this.#keep(this.#ports.pending()));
		} catch (error: unknown) {
			console.error(
				"[devhub] what became of a held message was not written down; it is tried again:",
				failureText(error),
			);
			if (!this.#ended) this.#rekeep.arm(this.#ports.clock.now() + RESAY_MS);
		}
	}

	/** Keep `pending` as the held messages, unless that is what is kept already. */
	async #keep(pending: readonly PendingMessage[]): Promise<void> {
		const messages = toKeep(this.#withOnItsWay(pending));
		if (
			this.#letGo.size === 0 &&
			JSON.stringify(messages) === JSON.stringify(this.#kept)
		)
			return;
		const written = [...this.#letGo].map(([id, count]) => ({
			id,
			written: count,
		}));
		const takenBack = this.#kept.filter(
			({ id }) =>
				!this.#letGo.has(id) && !messages.some((each) => each.id === id),
		);
		await this.#keeping.keep(messages, [
			...written,
			...takenBack.map(({ id }) => ({ id })),
		]);
		for (const { id } of written) this.#letGo.delete(id);
		this.#kept = messages;
	}

	/**
	 * Which of `pending` is on its way now, if one is: the one being written,
	 * else the first, if it is not waiting for the person (a failed write,
	 * open to change) or for its time (tried again) and nothing of the
	 * conversation's is in its way (`HeldPorts.clear`). One under review waits
	 * in nobody's way. The one place this is decided: it is what is shown
	 * (`HeldState` `going`) and what is written (`next`).
	 */
	#onItsWay(pending: readonly PendingMessage[]): PendingId | undefined {
		if (this.#writing !== undefined) return this.#writing;
		const next = pending.find((each) => each.state.kind !== "review");
		if (next === undefined || standsHeld(next) || next.state.kind === "open")
			return undefined;
		if (
			(waitsFor(next).kind === "again" || this.#refused.has(next.id)) &&
			this.#retry.at !== undefined
		)
			return undefined;
		return this.#ports.clear(next) ? next.id : undefined;
	}

	/** The one to write next, or to wake the CLI for: none while one is being written. */
	get next(): PendingId | undefined {
		return this.#writing === undefined
			? this.#onItsWay(this.#ports.pending())
			: undefined;
	}
}
