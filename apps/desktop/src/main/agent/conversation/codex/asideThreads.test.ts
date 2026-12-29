/** A side question asked of Codex, on a fork of the conversation's thread. */

import { anAside } from "../../../../model/aside.testKit.js";
import { describe, expect, it } from "vitest";
import {
	fixture,
	MAIN,
	OPTIONS,
	outline,
	ready,
	aCodexTurn,
} from "./adapter.testKit.js";
import { CodexAdapter } from "./adapter.js";
import { RESTART_MARK } from "../journalMarks.js";
import { applyEvent } from "../../../../model/transcriptFold.js";
import { conversationStatus } from "../../../../model/conversationReadings.js";
import { aSend } from "../commands.testKit.js";

describe("a side question", () => {
	const FORK = "00000000-0000-7000-8000-00000000000f";

	/** A conversation in the middle of its first turn, with `aside-1` asked. */
	function asked() {
		const harness = ready();
		harness.command(aSend("go"));
		for (const line of fixture("turn.handwritten.ndjson").slice(0, 4))
			harness.receive(line);
		harness.transcript = applyEvent(harness.transcript, {
			type: "asides",
			asides: [anAside({ id: "aside-1", question: "Which file?", at: 1 })],
		});
		const from = harness.written.length;
		const before = outline(harness.transcript);
		harness.command({
			kind: "aside",
			id: "aside-1",
			message: "Which file?",
		});
		const outcome = () => harness.transcript.asides[0]!.outcome;
		return { harness, from, before, outcome };
	}

	const thread = { id: FORK, ephemeral: true, historyMode: "legacy" };
	const forked = {
		id: "aside/aside-1/fork",
		result: { thread, model: "gpt", cwd: "/work" },
	};
	const started = {
		method: "thread/started",
		params: { thread },
	};
	const said = (text: string) => ({
		method: "item/completed",
		params: {
			threadId: FORK,
			turnId: "side",
			completedAtMs: 1790000000000,
			item: {
				type: "agentMessage",
				id: "side-say",
				text,
				phase: "final_answer",
				memoryCitation: null,
				delivery: null,
				questions: null,
			},
		},
	});
	const over = (status: string, error: unknown = null) => ({
		method: "turn/completed",
		params: {
			threadId: FORK,
			turn: aCodexTurn("side", {
				itemsView: "notLoaded",
				status,
				error,
				startedAt: 1790000000,
				completedAt: 1790000001,
				durationMs: 1000,
			}),
		},
	});

	it("is asked on an ephemeral, read-only fork, and nothing of it is in the conversation", () => {
		const { harness, from, before, outcome } = asked();
		expect(harness.writesSince(from)).toEqual([
			{
				id: "aside/aside-1/fork",
				method: "thread/fork",
				params: expect.objectContaining({
					threadId: MAIN,
					ephemeral: true,
					sandbox: "read-only",
					approvalPolicy: "never",
				}) as unknown,
			},
		]);
		harness.receive(started);
		harness.receive(forked);
		const turn = harness.lastWrite() as {
			method: string;
			params: { threadId: string; input: { text: string }[] };
		};
		expect(turn.method).toBe("turn/start");
		expect(turn.params.threadId).toBe(FORK);
		expect(turn.params.input[0]!.text).toBe("Which file?");
		harness.receive({ id: "aside/aside-1/turn", result: { turn: {} } });
		harness.receive(said("config.toml"));
		harness.receive(over("completed"));
		expect(outcome()).toEqual({ kind: "answered", answer: "config.toml" });
		expect(harness.lastWrite()).toEqual({
			id: "aside/aside-1/leave",
			method: "thread/unsubscribe",
			params: { threadId: FORK },
		});
		expect(outline(harness.transcript)).toEqual(before);
		expect(conversationStatus(harness.transcript)).toBe("working");
	});

	it("takes the fork's announcement after its reply too", () => {
		const { harness, before, outcome } = asked();
		harness.receive(forked);
		harness.receive(started);
		harness.receive(said("yes"));
		harness.receive(over("completed"));
		expect(outcome()).toEqual({ kind: "answered", answer: "yes" });
		expect(outline(harness.transcript)).toEqual(before);
	});

	it("says why when Codex refuses the fork, fails the turn, says nothing, or ends", () => {
		const refused = asked();
		refused.harness.receive({
			id: "aside/aside-1/fork",
			error: { code: -32600, message: "no rollout" },
		});
		expect(refused.outcome()).toMatchObject({
			kind: "failed",
			reason: expect.stringContaining("no rollout") as unknown,
		});

		const failed = asked();
		failed.harness.receive(forked);
		failed.harness.receive(
			over("failed", {
				message: "overloaded",
				codexErrorInfo: null,
				additionalDetails: null,
			}),
		);
		expect(failed.outcome()).toMatchObject({
			kind: "failed",
			reason: expect.stringContaining("overloaded") as unknown,
		});

		const silent = asked();
		silent.harness.receive(forked);
		silent.harness.receive(over("completed"));
		expect(silent.outcome()?.kind).toBe("failed");

		const ended = asked();
		ended.harness.receive(forked);
		ended.harness.receive(RESTART_MARK);
		expect(ended.outcome()?.kind).toBe("failed");
	});

	it("refuses what the fork asks for, and does not ask the person", () => {
		const { harness } = asked();
		harness.receive(forked);
		harness.receive({
			id: 77,
			method: "item/commandExecution/requestApproval",
			params: { threadId: FORK, turnId: "side", itemId: "x" },
		});
		expect(harness.lastWrite()).toMatchObject({
			id: 77,
			error: expect.anything() as unknown,
		});
		expect(harness.transcript.requests).toEqual([]);
	});

	it("reads back to the same answer, asking nothing again", () => {
		const { harness, outcome } = asked();
		harness.receive(forked);
		harness.receive(said("config.toml"));
		harness.receive(over("completed"));
		const replayed = new CodexAdapter(OPTIONS);
		const answers = harness.lines.flatMap(({ sent, line }) =>
			(sent ? replayed.sent(line) : replayed.received(line)).events.filter(
				(event) => event.type === "aside-answer",
			),
		);
		expect(answers).toEqual([
			{ type: "aside-answer", id: "aside-1", outcome: outcome() },
		]);
	});

	it("is heard as a request of its Agent's session, as the main thread's own are", () => {
		const { harness } = asked();
		const told = (threadId: string, totalTokens: number) =>
			harness.adapter.received(
				JSON.stringify({
					method: "thread/tokenUsage/updated",
					params: {
						threadId,
						turnId: "t",
						tokenUsage: {
							total: {
								totalTokens,
								inputTokens: 900,
								cachedInputTokens: 600,
								outputTokens: 100,
							},
							last: {
								totalTokens: 500,
								inputTokens: 450,
								cachedInputTokens: 300,
								outputTokens: 50,
							},
							modelContextWindow: 200_000,
						},
					},
				}),
				7,
			).used;
		harness.receive(forked);
		harness.receive(started);
		const request = {
			at: 7,
			session: MAIN,
			counts: {
				input: 150,
				output: 50,
				cacheRead: 300,
				cacheWrite5m: 0,
				cacheWrite1h: 0,
			},
		};
		expect(told(MAIN, 1000)).toEqual([
			expect.objectContaining({ ...request, key: `${MAIN}:1000` }),
		]);
		expect(told(FORK, 1000)).toEqual([
			expect.objectContaining({ ...request, key: `${FORK}:1000` }),
		]);
		expect(told("00000000-0000-7000-8000-0000000000cc", 1000)).toBeUndefined();
	});
});
