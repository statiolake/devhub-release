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

import type { ThreadForkParams } from "./protocol/v2/ThreadForkParams.js";
import type { TurnStartParams } from "./protocol/v2/TurnStartParams.js";
import {
	AsideForks,
	type AsideCall,
	type AsideForksPorts,
} from "../asideForks.js";
import {
	errorNotification,
	itemNotification,
	turnNotification,
} from "./decode.js";

/** What a question is asked with, beside its words. */
export interface AsideTurn {
	readonly thread: string;
	readonly cwd: string;
	readonly model: string | undefined;
	readonly effort: string | undefined;
	readonly message: string;
}

export interface AsideThreadsPorts extends AsideForksPorts {
	readonly reader: () => Parameters<typeof turnNotification>[0];
}

export class AsideThreads extends AsideForks<AsideTurn> {
	protected readonly agent = "Codex";
	protected readonly envelope = {};

	constructor(private readonly ports: AsideThreadsPorts) {
		super(ports);
	}

	protected forkCall(turn: AsideTurn): AsideCall {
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

	protected turnCall(turn: AsideTurn, thread: string): AsideCall {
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

	protected leaveCall(thread: string): AsideCall {
		return { method: "thread/unsubscribe", params: { threadId: thread } };
	}

	protected forkIn(result: unknown): unknown {
		return (result as { readonly thread?: { readonly id?: unknown } } | null)
			?.thread?.id;
	}

	protected refused(_step: "fork" | "turn", said: string): string {
		return `Codex が横の質問を受け付けませんでした（Codex: ${said}）。メインの会話で聞いてください。`;
	}

	/** What app-server says unasked; whether it was of a question's thread. Throws `ProtocolMismatch`. */
	notified(method: string, params: unknown): boolean {
		const said = params as {
			readonly threadId?: unknown;
			readonly thread?: {
				readonly id?: unknown;
				readonly ephemeral?: unknown;
			};
		} | null;
		if (method === "thread/started") {
			// Before or after the fork's own answer.
			const { id, ephemeral } = said?.thread ?? {};
			if (typeof id !== "string") return false;
			if (this.questionOf(id) !== undefined) return true;
			const waiting = this.forking;
			if (ephemeral !== true || waiting === undefined) return false;
			this.started(waiting, id);
			return true;
		}
		const question = this.questionOf(said?.threadId);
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
		return (
			this.questionOf(
				(params as { readonly threadId?: unknown } | null)?.threadId,
			) !== undefined
		);
	}
}
