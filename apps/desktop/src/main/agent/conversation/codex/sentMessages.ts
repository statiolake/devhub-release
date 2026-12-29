/**
 * The messages DevHub wrote to app-server, each until the end of the turn that
 * answers it. app-server answers the call that wrote one, hands it back as an
 * item of its turn, and ends that turn, in whatever order; one it never hands
 * back is answered by its turn's end all the same.
 */

import type { SessionId } from "../../../../model/ids.js";
import { turnEndEntry } from "./entryIds.js";
import type { TurnSteerParams } from "./protocol/v2/TurnSteerParams.js";
import type { TurnStartParams } from "./protocol/v2/TurnStartParams.js";
import { imageAt } from "./items.js";
import type { TranscriptWriter } from "../transcriptWriter.js";
import {
	entryId,
	type EntryId,
	isSentImage,
	type SentImage,
	type SendingMessage,
	sentOrigin,
	type SentOrigin,
} from "../../../../model/conversation.js";
import { sendOf } from "../../../../model/sendLedger.js";

/** DevHub's id for a user message it writes: whom for, then its own count (`devhub-person-3`). */
const messageId = (origin: SentOrigin, count: number): string =>
	`devhub-${origin}-${String(count)}`;

/** What a message's id says, as app-server hands it back; undefined: none DevHub wrote (`messageId`). */
export function readMessageId(
	id: string | null | undefined,
): { readonly origin: SentOrigin; readonly count: number } | undefined {
	const match = /^devhub-([a-z-]+)-(\d+)$/u.exec(id ?? "");
	return match === null
		? undefined
		: { origin: sentOrigin(match[1]), count: Number(match[2]) };
}

/** An image DevHub wrote: from its bytes, so it is read back as them. */
function ownImage(url: string): SentImage {
	const image = imageAt(url);
	if (!isSentImage(image))
		throw new Error(`DevHub sent Codex an image by its place: ${url}`);
	return image;
}

export class CodexSentMessages {
	/** The number of the next message's id. */
	private next = 0;
	/**
	 * The messages written and not yet taken, by the call that wrote each,
	 * with the thread it went to and, once app-server has answered the call,
	 * the turn it went to: the `turn/completed` of that turn answers it,
	 * whether or not its item came back.
	 */
	private readonly sending = new Map<
		string,
		{
			readonly thread: string;
			readonly message: SendingMessage;
			turn: string | undefined;
		}
	>();
	/**
	 * The conversation's messages each turn of its thread took in and has not
	 * ended yet, by the turn: handed back as an item of it, or written to it
	 * (`answerSent`). The turn's end answers them (`TurnEndEntry.answers`).
	 */
	private readonly turnSends = new Map<string, string[]>();

	constructor(
		private readonly writer: TranscriptWriter,
		/** The conversation's own thread; a message to another is not the conversation's. */
		private readonly main: () => SessionId | undefined,
	) {}

	/** The id of a message about to be written, which says whom DevHub wrote it for. */
	id(origin: SentOrigin): string {
		const id = messageId(origin, this.next);
		this.next += 1;
		return id;
	}

	/** `call` wrote a message; false when it is none of DevHub's naming. */
	wrote(call: string, params: TurnStartParams | TurnSteerParams): boolean {
		const id = params.clientUserMessageId;
		const own = readMessageId(id);
		if (id == null || own === undefined) return false;
		this.next = Math.max(this.next, own.count + 1);
		// Sending until its item comes back, or its turn ends.
		this.sending.set(call, {
			thread: params.threadId,
			turn: undefined,
			message: {
				id,
				text: inputText(params.input),
				images: params.input.flatMap((input) =>
					input.type === "image" && "url" in input ? [ownImage(input.url)] : [],
				),
				origin: own.origin,
			},
		});
		this.tellSending();
		return true;
	}

	/** Whether a message to the conversation's thread waits for the turn that answers it. */
	get waiting(): boolean {
		return [...this.sending.values()].some(
			(each) => each.thread === this.main(),
		);
	}

	/** app-server answered `call`: its message went to `turn`, which may have ended already. */
	wentTo(call: string, turn: string): void {
		const sent = this.sending.get(call);
		if (sent === undefined) return;
		sent.turn = turn;
		if (this.writer.entry(turnEndEntry(sent.thread, turn)) !== undefined)
			this.answerSent(sent.thread, turn);
	}

	/** app-server refused `call`, for `why`: its message did not arrive. */
	refused(call: string, why: string): void {
		const sent = this.sending.get(call);
		if (sent === undefined) return;
		// A subagent's are not the conversation's.
		if (sent.thread === this.main())
			this.writer.emit({
				type: "dropped",
				sends: [sent.message.id],
				reason: "refused",
				refused: why,
			});
		this.sending.delete(call);
		this.tellSending();
	}

	/** app-server was replaced, or the thread left: no call of before is answered, and no turn ends. */
	forget(): void {
		this.sending.clear();
		this.turnSends.clear();
	}

	/** Whether the message named `name` is one DevHub wrote to `threadId`, still sending. */
	isSending(threadId: string, name: string | null): boolean {
		return (
			threadId === this.main() &&
			[...this.sending.values()].some(
				(each) => each.thread === threadId && each.message.id === name,
			)
		);
	}

	/**
	 * The message named `name` is in the conversation now, no longer sending:
	 * taken in by `turn`, which it is an item of and which answers it.
	 */
	handedBack(name: string | null, turn: string | undefined): void {
		for (const [call, each] of this.sending) {
			if (each.message.id === name) this.sending.delete(call);
		}
		if (turn !== undefined && name !== null) this.tookIn(turn, name);
		this.tellSending();
	}

	/** The turn of the conversation's thread ended: the messages it answers. */
	answeredBy(threadId: string, turn: string): readonly string[] {
		this.answerSent(threadId, turn);
		const answers = this.turnSends.get(turn) ?? [];
		this.turnSends.delete(turn);
		return answers;
	}

	/**
	 * A turn of the conversation's thread ended: each message written to it
	 * that app-server never handed back as an item is answered all the same,
	 * drawn as the person's words where it was sending.
	 */
	private answerSent(threadId: string, turn: string): void {
		if (threadId !== this.main()) return;
		let answered = false;
		const late: string[] = [];
		for (const [call, each] of this.sending) {
			if (each.thread !== threadId || each.turn !== turn) continue;
			this.sending.delete(call);
			answered = true;
			this.writer.emit({
				type: "entry",
				entry: {
					kind: "user",
					id: entryId(`${threadId}/sent/${each.message.id}`),
					parent: null,
					text: each.message.text,
					images: each.message.images,
					origin: each.message.origin,
					rewindable: false,
					send: each.message.id,
				},
			});
			this.tookIn(turn, each.message.id);
			late.push(each.message.id);
		}
		if (answered) this.tellSending();
		// Its turn ended already (`turn/completed` came before the answer to
		// the call that wrote it): that end answered it too.
		const ended = this.writer.entry(turnEndEntry(threadId, turn));
		if (ended?.kind === "turn-end" && late.length > 0) {
			this.turnSends.delete(turn);
			this.writer.emit({
				type: "entry",
				entry: { ...ended, answers: [...ended.answers, ...late] },
			});
		}
	}

	/** Turn `turn` of the conversation's thread took in message `send`. */
	private tookIn(turn: string, send: string): void {
		const sends = this.turnSends.get(turn);
		if (sends === undefined) this.turnSends.set(turn, [send]);
		else sends.push(send);
	}

	/**
	 * The conversation's messages written and not yet taken, as the transcript
	 * shows them sending: those to its own thread, not to a subagent's.
	 */
	tellSending(): void {
		this.writer.emit({
			type: "sending",
			sending: [...this.sending.values()].flatMap((each) =>
				each.thread === this.main() ? [each.message] : [],
			),
		});
	}

	/** The message DevHub wrote that entry `id` was drawn as, if it was drawn as one. */
	drawnSend(id: EntryId): string | undefined {
		const drawn = this.writer.entry(id);
		return drawn === undefined ? undefined : sendOf(drawn);
	}
}

/** The text of what is sent to Codex, or read back: its text parts, a line each. */
export function inputText(
	parts: readonly (
		| { readonly type: "text"; readonly text: string }
		| { readonly type: string }
	)[],
): string {
	return parts
		.flatMap((one) => ("text" in one && one.type === "text" ? [one.text] : []))
		.join("\n");
}
