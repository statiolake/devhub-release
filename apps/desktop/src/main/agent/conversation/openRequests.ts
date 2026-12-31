/**
 * What an Agent's CLI has asked the person and DevHub has not answered, with
 * what its protocol needs to answer it. It is one CLI process's: a CLI started
 * again has asked nothing.
 */

import { ConversationRefused } from "./failures.js";
import type { JsonValue } from "../../../model/jsonValue.js";
import { cannotTake } from "../../../model/requestChoices.js";
import type {
	PendingRequest,
	RequestAnswer,
	RequestId,
} from "../../../model/conversation.js";
import type { TranscriptWriter } from "./transcriptWriter.js";

/** How an answer is spelled in the protocol; a kind of answer the card cannot give is absent. */
export interface RequestReply {
	/** `text`: the words of a choice that takes them. */
	readonly choice?: (id: string, text: string | undefined) => JsonValue;
	readonly answers?: (
		answer: Extract<RequestAnswer, { kind: "answers" }>,
	) => JsonValue;
}

export interface RequestAsRead
	extends Pick<PendingRequest, "subject" | "choices"> {
	readonly reply: RequestReply;
}

interface Open<Held> {
	readonly request: PendingRequest;
	readonly reply: RequestReply;
	readonly held: Held;
}

/** `Held` is what else the protocol needs of a request while it is open. */
export class OpenRequests<Held> {
	private readonly open = new Map<RequestId, Open<Held>>();

	constructor(private readonly writer: TranscriptWriter) {}

	asked(request: PendingRequest, reply: RequestReply, held: Held): void {
		this.open.set(request.id, { request, reply, held });
		this.writer.emit({ kind: "request-opened", request });
	}

	find(which: (held: Held) => boolean): Omit<Open<Held>, "reply"> | undefined {
		for (const { request, held } of this.open.values())
			if (which(held)) return { request, held };
		return undefined;
	}

	/**
	 * One that is over by now (the answer crossed another, or its CLI took it
	 * back) is refused in words; an answer its card could not have given is
	 * DevHub's own mistake, and throws.
	 */
	answer(
		id: RequestId,
		answer: RequestAnswer,
	): { readonly reply: JsonValue; readonly held: Held } {
		const found = this.open.get(id);
		if (found === undefined)
			throw new ConversationRefused(
				"この依頼はもう開いていません。先に答えられたか、エージェントが取り下げています。答えは送っていません。",
			);
		const { request, reply, held } = found;
		if (answer.kind === "answers") {
			if (reply.answers === undefined)
				throw new Error(`request ${id} takes one of its choices, not answers`);
			return { reply: reply.answers(answer), held };
		}
		const choice = request.choices.find((each) => each.id === answer.choiceId);
		if (choice === undefined || reply.choice === undefined)
			throw new Error(
				`request ${id} did not offer the choice ${JSON.stringify(answer.choiceId)}`,
			);
		if (cannotTake(choice, answer.text))
			throw new Error(`choice ${choice.id} of request ${id} takes no text`);
		return { reply: reply.choice(choice.id, answer.text), held };
	}

	/** What it held, if it was open. */
	close(id: RequestId): Held | undefined {
		const found = this.open.get(id);
		if (found === undefined) return undefined;
		this.open.delete(id);
		// One about a call the CLI took back went with the call.
		if (this.writer.current.requests.some((request) => request.id === id))
			this.writer.emit({ kind: "request-closed", requestId: id });
		return found.held;
	}

	closeAll(which: (held: Held) => boolean = () => true): void {
		for (const [id, { held }] of [...this.open])
			if (which(held)) this.close(id);
	}
}
