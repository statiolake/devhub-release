/**
 * What an Agent's CLI has asked the person and DevHub has not answered: its
 * permissions, its questions, an MCP server's elicitations. Each is a card in
 * the transcript (`Transcript.requests`) and, here, what its protocol needs to
 * answer it. It is one CLI process's: a CLI started again has asked nothing.
 */

import type { JsonValue } from "../../../model/jsonValue.js";
import type {
	PendingRequest,
	RequestAnswer,
	RequestId,
} from "../../../model/conversation.js";
import type { TranscriptWriter } from "./transcriptWriter.js";

/** How an answer is spelled in the protocol; a kind of answer the card cannot give is absent. */
export interface RequestReply {
	/** For one of the card's choices, with the words of one that takes them. */
	readonly choice?: (id: string, text: string | undefined) => JsonValue;
	/** For what was filled in: questions, an elicitation's form. */
	readonly answers?: (
		answer: Extract<RequestAnswer, { kind: "answers" }>,
	) => JsonValue;
}

/** A request as an adapter reads it: what is asked, the rows, and how it is answered. */
export interface RequestCard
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
		this.writer.emit({ type: "request-opened", request });
	}

	/** The request whose `held` is so, if one is open. */
	find(
		which: (held: Held) => boolean,
	): { readonly request: PendingRequest; readonly held: Held } | undefined {
		for (const { request, held } of this.open.values())
			if (which(held)) return { request, held };
		return undefined;
	}

	/**
	 * What to write for `answer` to request `id`. An answer its card could not
	 * have given is DevHub's own mistake, and throws.
	 */
	answer(
		id: RequestId,
		answer: RequestAnswer,
	): { readonly reply: JsonValue; readonly held: Held } {
		const found = this.open.get(id);
		if (found === undefined)
			throw new Error(`request ${id} is not open, so it cannot be answered`);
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
		if (answer.text !== undefined && !choice.takesText)
			throw new Error(`choice ${choice.id} of request ${id} takes no text`);
		return { reply: reply.choice(choice.id, answer.text), held };
	}

	/** Request `id` is over: answered, or taken back. What it held, if it was open. */
	close(id: RequestId): Held | undefined {
		const found = this.open.get(id);
		if (found === undefined) return undefined;
		this.open.delete(id);
		// One about a call the CLI took back went with the call.
		if (this.writer.current.requests.some((request) => request.id === id))
			this.writer.emit({ type: "request-closed", request: id });
		return found.held;
	}

	/** Those `which` holds of are over: the turn that asked ended, or the CLI did. */
	closeAll(which: (held: Held) => boolean = () => true): void {
		for (const [id, { held }] of [...this.open])
			if (which(held)) this.close(id);
	}
}
