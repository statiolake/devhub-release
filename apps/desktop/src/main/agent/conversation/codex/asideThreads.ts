/**
 * Codex's side questions (`../asideForks.ts`): each is a thread of its own on
 * the Agent's app-server, kept nowhere (`ephemeral`).
 *
 * - `thread/fork` with a read-only sandbox and no approvals: it can read and
 *   search to answer, and can neither change anything nor ask for leave to.
 *   The conversation's instructions are left as they are, so its request
 *   starts as the conversation's does and reads the same prompt cache.
 * - `turn/start` with the question, once the fork is there.
 * - `thread/unsubscribe` once the turn is over.
 */

import type { ProtocolCall } from "../protocolAdapter.js";
import type { AnsweredStep } from "../asideRequest.js";
import { ASK_IN_THE_CONVERSATION, type AsideFork } from "../aside.js";
import { AGENT_KIND_NAMES } from "../../../../model/agentProfile.js";
import type { ThreadForkParams } from "./protocol/v2/ThreadForkParams.js";
import type { TurnStartParams } from "./protocol/v2/TurnStartParams.js";
import { AsideForks, type AsideForksPorts } from "../asideForks.js";
import {
	errorNotification,
	itemNotification,
	threadOf,
	threadOpenedResponse,
	threadStarted,
	turnNotification,
} from "./decode.js";
import { ASIDES_NAME } from "../../../../model/aside.js";

/** What a question is asked with, beside its words. */
export interface AsideTurn extends Omit<AsideFork, "session"> {
	readonly thread: string;
	readonly cwd: string;
}

export interface AsideThreadsPorts extends AsideForksPorts {
	readonly reader: () => Parameters<typeof turnNotification>[0];
}

export class AsideThreads extends AsideForks<AsideTurn> {
	protected readonly agent = AGENT_KIND_NAMES.codex;
	protected readonly envelope = {};

	constructor(private readonly ports: AsideThreadsPorts) {
		super(ports);
	}

	protected forkCall(turn: AsideTurn): ProtocolCall {
		return {
			method: "thread/fork",
			params: {
				threadId: turn.thread,
				cwd: turn.cwd,
				ephemeral: true,
				sandbox: "read-only",
				approvalPolicy: "never",
				// Its history is the conversation's, which DevHub has.
				excludeTurns: true,
				...(turn.model === undefined ? {} : { model: turn.model }),
			} satisfies ThreadForkParams,
		};
	}

	protected turnCall(turn: AsideTurn, thread: string): ProtocolCall {
		return {
			method: "turn/start",
			params: {
				threadId: thread,
				input: [{ type: "text", text: turn.message, text_elements: [] }],
				...(turn.model === undefined ? {} : { model: turn.model }),
				...(turn.effort === undefined
					? {}
					: { effort: turn.effort as TurnStartParams["effort"] }),
			} satisfies TurnStartParams,
		};
	}

	protected leaveCall(thread: string): ProtocolCall {
		return { method: "thread/unsubscribe", params: { threadId: thread } };
	}

	protected forkIn(result: unknown): string {
		return threadOpenedResponse(this.ports.reader(), result).thread.id;
	}

	protected refused(_step: AnsweredStep, said: string): string {
		return `Codex が${ASIDES_NAME}を受け付けませんでした（Codex: ${said}）。${ASK_IN_THE_CONVERSATION}`;
	}

	/** What app-server says unasked; whether it was of a question's thread. Throws `ProtocolMismatch`. */
	notified(method: string, params: unknown): boolean {
		if (method === "thread/started") {
			const { id, ephemeral } = threadStarted(this.ports.reader(), params);
			// Before or after the fork's own answer.
			if (this.questionOf(id) !== undefined) return true;
			const waiting = this.forking;
			if (!ephemeral || waiting === undefined) return false;
			this.started(waiting, id);
			return true;
		}
		const question = this.questionOf(threadOf(params));
		if (question === undefined) return false;
		const open = this.openOf(question);
		if (open === undefined) return true;
		switch (method) {
			case "item/completed": {
				const { item } = itemNotification(this.ports.reader(), params);
				if (item.type === "agentMessage") open.answer = item.text;
				return true;
			}
			case "error": {
				const error = errorNotification(this.ports.reader(), params);
				if (!error.willRetry) this.failed(question, error.message);
				return true;
			}
			case "turn/completed": {
				const { turn } = turnNotification(this.ports.reader(), params);
				if (turn.status === "completed") this.done(question);
				else this.failed(question, turn.error?.message ?? turn.status);
				return true;
			}
			case "thread/closed":
				this.failed(question, "thread closed");
				return true;
			default:
				return true;
		}
	}

	/** Whether a request of app-server's is of a question's thread: nobody is there to answer it. */
	asks(params: unknown): boolean {
		return this.questionOf(threadOf(params)) !== undefined;
	}
}
