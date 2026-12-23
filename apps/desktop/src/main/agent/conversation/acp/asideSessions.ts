/**
 * An ACP agent's side questions (`../asideForks.ts`): each is a session of
 * its own on the Agent's process.
 *
 * - `session/fork`, which an agent offers by advertising it
 *   (`sessionCapabilities.fork`).
 * - `session/prompt` with the question, once the fork is there.
 * - `session/delete`, else `session/close`, whichever it advertises, once
 *   the prompt is answered.
 *
 * ACP has no way to open a session without tools. The question says to use
 * none; an answer that begins with one is stopped there (`session/cancel`),
 * and whatever the fork asks of the person is turned down. In a mode where the
 * agent asks for nothing, a tool may have run by then
 * (`docs/agent-gui.md`, "A question on the side").
 */

import { unservedError } from "../unserved.js";
import { cancelLine, CANCELLED } from "./requests.js";
import { asideFailed, ASIDE_NEEDS_TOOLS } from "../aside.js";
import {
	AsideForks,
	type AsideCall,
	type AsideForksPorts,
} from "../asideForks.js";

/** How an agent lets go of a session. */
export type LeaveMethod = "session/delete" | "session/close";

/** What a question is asked with. */
export interface AsidePrompt {
	readonly session: string;
	readonly cwd: string;
	readonly message: string;
}

export interface AsideSessionsPorts extends AsideForksPorts {
	/** The agent, as the person's sentences name it. */
	readonly agent: () => string;
	/** The conversation's own session. */
	readonly session: () => string | undefined;
	/** How the agent lets go of a session, if it advertised a way. */
	readonly leave: () => LeaveMethod | undefined;
}

export class AsideSessions extends AsideForks<AsidePrompt> {
	protected readonly envelope = { jsonrpc: "2.0" };
	/** The message each answer's last words were of (`messageId`), by the question. */
	readonly #messages = new Map<string, unknown>();

	constructor(private readonly ports: AsideSessionsPorts) {
		super(ports);
	}

	protected get agent(): string {
		return this.ports.agent();
	}

	protected forkCall({ session, cwd }: AsidePrompt): AsideCall {
		return {
			method: "session/fork",
			params: { sessionId: session, cwd, mcpServers: [] },
		};
	}

	protected turnCall({ message }: AsidePrompt, session: string): AsideCall {
		return {
			method: "session/prompt",
			params: {
				sessionId: session,
				prompt: [{ type: "text", text: message }],
			},
		};
	}

	protected leaveCall(session: string): AsideCall | undefined {
		const method = this.ports.leave();
		return method === undefined
			? undefined
			: { method, params: { sessionId: session } };
	}

	protected forkIn(result: unknown): unknown {
		return (result as { readonly sessionId?: unknown } | null)?.sessionId;
	}

	protected refused(step: "fork" | "turn", said: string): string {
		const { agent } = this;
		return step === "fork"
			? `${agent} が会話を分岐できませんでした（${agent}: ${said}）。番の途中なら、終わってからもう一度聞くか、メインの会話で聞いてください。`
			: asideFailed(agent, said);
	}

	/** A prompt's reply is its end. */
	protected override turnReplied(question: string, result: unknown): void {
		const stopReason = (result as { readonly stopReason?: unknown } | null)
			?.stopReason;
		if (stopReason === "end_turn") this.done(question);
		else this.failed(question, String(stopReason));
	}

	/** A line DevHub wrote; whether it was about a question. */
	sent(message: { readonly id?: unknown; readonly params?: unknown }): boolean {
		return (
			this.wrote(message.id) || this.#about(message.params, false) !== undefined
		);
	}

	/** What the agent says unasked; whether it was of a question's session. */
	notified(params: unknown): boolean {
		const question = this.#about(params, true);
		if (question === undefined) return false;
		const open = this.openOf(question);
		if (open === undefined || !open.asked) return true;
		const { update } = params as {
			readonly update?: {
				readonly sessionUpdate?: unknown;
				readonly messageId?: unknown;
				readonly content?: { readonly type?: unknown; readonly text?: unknown };
			};
		};
		if (update?.sessionUpdate === "tool_call") this.#stop(question);
		else if (
			update?.sessionUpdate === "agent_message_chunk" &&
			typeof update.content?.text === "string"
		) {
			if (
				open.answer !== "" &&
				update.messageId !== this.#messages.get(question)
			)
				open.answer += "\n\n";
			this.#messages.set(question, update.messageId);
			open.answer += update.content.text;
		}
		return true;
	}

	/**
	 * A request of the agent's; whether it was of a question's session, where
	 * nobody is there to answer: a permission is turned down as a stopped
	 * prompt's is, anything else is refused.
	 */
	asks(method: string, id: string | number, params: unknown): boolean {
		const question = this.#about(params, true);
		if (question === undefined) return false;
		this.write(
			JSON.stringify({
				jsonrpc: "2.0",
				id,
				...(method === "session/request_permission"
					? { result: { outcome: CANCELLED } }
					: { error: unservedError(`${method} to a side question`) }),
			}),
		);
		this.#stop(question);
		return true;
	}

	/**
	 * Whose question what is said with `params` is about. An agent may speak
	 * of a fork before it names it in its reply: `early`, a session that is
	 * not the conversation's is then the one being forked.
	 */
	#about(params: unknown, early: boolean): string | undefined {
		const session = (
			params as { readonly sessionId?: unknown } | null | undefined
		)?.sessionId;
		if (typeof session !== "string" || session === this.ports.session())
			return undefined;
		return this.questionOf(session) ?? (early ? this.forking : undefined);
	}

	/** It went for a tool: stop it there. */
	#stop(question: string): void {
		const session = this.openOf(question)?.fork;
		if (session === undefined) return;
		this.write(cancelLine(session));
		this.over(question, { kind: "failed", reason: ASIDE_NEEDS_TOOLS });
	}
}
