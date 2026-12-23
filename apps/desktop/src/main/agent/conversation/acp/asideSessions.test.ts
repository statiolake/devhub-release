/**
 * A side question of an ACP agent's (`asideSessions.ts`), through its
 * adapter: asked on a fork where the agent advertises one, and kept apart
 * from the conversation.
 */

import { ConversationRefused } from "../failures.js";
import { describe, expect, it } from "vitest";
import { applyEvent } from "../../../../model/transcriptFold.js";
import {
	EMPTY_TRANSCRIPT,
	type ConversationEvent,
	type Transcript,
} from "../../../../model/conversation.js";
import { ASIDE_NEEDS_TOOLS, ASIDE_UNSUPPORTED } from "../aside.js";
import type { AdapterStep } from "../protocolAdapter.js";
import { AcpAdapter } from "./adapter.js";

const OPTIONS = {
	clientVersion: "0.1.0",
	cwd: "/home/user/project",
	resumeSessionId: undefined,
	kind: "acp",
} as const;

class Harness {
	readonly adapter = new AcpAdapter(OPTIONS);
	transcript: Transcript = EMPTY_TRANSCRIPT;
	readonly lines: { readonly sent: boolean; readonly line: string }[] = [];

	private fold(step: AdapterStep): void {
		for (const event of step.events)
			this.transcript = applyEvent(this.transcript, event);
		for (const line of step.replies) this.write(line);
	}

	write(line: string): void {
		this.lines.push({ sent: true, line });
		this.fold(this.adapter.sent(line));
	}

	receive(message: object): void {
		const line = JSON.stringify({ jsonrpc: "2.0", ...message });
		this.lines.push({ sent: false, line });
		this.fold(this.adapter.received(line));
	}

	get written(): unknown[] {
		return this.lines
			.filter(({ sent }) => sent)
			.map(({ line }) => JSON.parse(line) as unknown);
	}

	update(sessionId: string, update: object): void {
		this.receive({ method: "session/update", params: { sessionId, update } });
	}
}

/** An agent with a session open that advertised `offered`. */
function open(offered: object): Harness {
	const harness = new Harness();
	for (const line of harness.adapter.opening()) harness.write(line);
	harness.receive({
		id: 0,
		result: {
			protocolVersion: 1,
			agentCapabilities: { sessionCapabilities: offered },
			agentInfo: { name: "sample", title: "Sample", version: "1" },
		},
	});
	harness.receive({ id: 1, result: { sessionId: "main" } });
	return harness;
}

/** The same with `aside-1` asked, and forked as `side`. */
function asked(offered: object = { fork: {}, close: {} }) {
	const harness = open(offered);
	const asides: ConversationEvent = {
		type: "asides",
		asides: [
			{
				id: "aside-1",
				question: "Which file?",
				by: undefined,
				at: 1,
				outcome: undefined,
			},
		],
	};
	harness.transcript = applyEvent(harness.transcript, asides);
	for (const line of harness.adapter.encode({
		kind: "aside",
		id: "aside-1",
		question: "Which file?",
		history: [],
	}))
		harness.write(line);
	return harness;
}

const chunk = (text: string, messageId?: string) => ({
	sessionUpdate: "agent_message_chunk",
	content: { type: "text", text },
	...(messageId === undefined ? {} : { messageId }),
});
const FORKED = { id: "aside/aside-1/fork", result: { sessionId: "side" } };
const outcome = (harness: Harness) => harness.transcript.asides[0]!.outcome;

describe("a side question of an ACP agent's", () => {
	it("no agent could answer is refused in the person's words, the protocol's in what is logged", () => {
		const { wire } = new ConversationRefused(ASIDE_UNSUPPORTED);
		expect(wire.detail).toContain("横の質問に対応していません");
		expect(wire.detail).not.toContain("ACP");
		expect(wire.technical).toContain("session/fork");
	});

	it("is offered only where the agent advertises a fork", () => {
		expect(open({ resume: {} }).transcript.session.aside).toBeUndefined();
		expect(open({ fork: {} }).transcript.session.aside).toEqual({
			way: "request",
			tools: "none",
		});
	});

	it("is asked on a fork, answered from its words, and let go of", () => {
		const harness = asked();
		expect(harness.written.at(-1)).toEqual({
			jsonrpc: "2.0",
			id: "aside/aside-1/fork",
			method: "session/fork",
			params: {
				sessionId: "main",
				cwd: "/home/user/project",
				mcpServers: [],
			},
		});
		// An agent may read the past back into the fork before it names it.
		harness.update("side", chunk("from the past"));
		harness.receive(FORKED);
		expect(harness.written.at(-1)).toMatchObject({
			id: "aside/aside-1/turn",
			method: "session/prompt",
			params: { sessionId: "side" },
		});
		harness.update("side", chunk("config", "m1"));
		harness.update("side", chunk(".toml", "m1"));
		harness.receive({
			id: "aside/aside-1/turn",
			result: { stopReason: "end_turn" },
		});
		expect(outcome(harness)).toEqual({
			kind: "answered",
			answer: "config.toml",
		});
		expect(harness.written.at(-1)).toMatchObject({
			method: "session/close",
			params: { sessionId: "side" },
		});
		harness.update("side", chunk("late"));
		expect(harness.transcript.entries).toEqual([]);
		expect(harness.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("deletes the fork where the agent can", () => {
		const harness = asked({ fork: {}, close: {}, delete: {} });
		harness.receive(FORKED);
		harness.receive({
			id: "aside/aside-1/turn",
			result: { stopReason: "refusal" },
		});
		expect(outcome(harness)?.kind).toBe("failed");
		expect(harness.written.at(-1)).toMatchObject({ method: "session/delete" });
	});

	it("is stopped at its first tool, and nobody is asked", () => {
		const called = asked();
		called.receive(FORKED);
		called.update("side", {
			sessionUpdate: "tool_call",
			toolCallId: "t",
			title: "Edit",
		});
		expect(called.written.at(-2)).toMatchObject({
			method: "session/cancel",
			params: { sessionId: "side" },
		});
		expect(outcome(called)).toEqual({
			kind: "failed",
			reason: ASIDE_NEEDS_TOOLS,
		});
		expect(called.transcript.asked).toEqual([]);

		const permission = asked();
		permission.receive(FORKED);
		permission.receive({
			id: 9,
			method: "session/request_permission",
			params: { sessionId: "side", toolCall: {}, options: [] },
		});
		expect(permission.written.at(-3)).toMatchObject({
			id: 9,
			result: { outcome: { outcome: "cancelled" } },
		});
		expect(outcome(permission)).toEqual({
			kind: "failed",
			reason: ASIDE_NEEDS_TOOLS,
		});
		expect(permission.transcript.requests).toEqual([]);
	});

	it("says why when the agent will not fork", () => {
		const harness = asked();
		harness.receive({
			id: "aside/aside-1/fork",
			error: { code: -32603, message: "session is busy" },
		});
		expect(outcome(harness)).toMatchObject({
			kind: "failed",
			reason: expect.stringContaining("session is busy") as unknown,
		});
	});

	it("reads back to the same answer", () => {
		const harness = asked();
		harness.receive(FORKED);
		harness.update("side", chunk("yes"));
		harness.receive({
			id: "aside/aside-1/turn",
			result: { stopReason: "end_turn" },
		});
		const again = new AcpAdapter(OPTIONS);
		const answers = harness.lines.flatMap(({ sent, line }) =>
			(sent ? again.sent(line) : again.received(line)).events.filter(
				(event) => event.type === "aside-answer",
			),
		);
		expect(answers).toEqual([
			{ type: "aside-answer", id: "aside-1", outcome: outcome(harness) },
		]);
	});
});
