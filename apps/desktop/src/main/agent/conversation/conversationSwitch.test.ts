/**
 * A conversation taken back, started again and moved to another session: the
 * plans of the adapter that the conversation carries out.
 */

import { sessionId } from "../../../model/ids.js";
import { conversationWith } from "./ports.testKit.js";
import { describe, it, expect, vi } from "vitest";
import {
	turns,
	settle,
	ids,
	drawnAs,
	endTurn,
	BrittleAdapter,
	BRITTLE_LINE,
} from "./conversation.testKit.js";
import { type FakeHost } from "./fakeHost.testKit.js";
import {
	rewindTargets,
	resumeAfterStopMessage,
} from "../../../model/conversationReadings.js";
import { entryId, newPendingId } from "../../../model/conversation.js";
import { ClaudeAdapter } from "./claude/adapter.js";
import { overMark } from "./hostOver.js";
import { RESTART_MARK, rewindMark } from "./journalMarks.js";

describe("rewinding", () => {
	it("goes back to before an earlier message, dropping every turn from it on, and replays to the same after a restart of DevHub", async () => {
		const { host, conversation } = await turns(["first", "second", "third"]);
		expect([...rewindTargets(conversation.reading().transcript)]).toEqual([
			"user:u1",
			"user:u2",
			"user:u3",
		]);

		expect(await conversation.rewind(entryId("user:u2"))).toBe("rewound");
		await settle();
		expect(host.restarts).toEqual([
			{
				args: ["--resume", "s-1", "--resume-session-at", "a1"],
				mark: [rewindMark(entryId("user:u2"), false)],
			},
		]);
		expect(ids(conversation)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
		]);
		await conversation.submit("second, better", []);
		await settle();
		expect(ids(conversation)).toEqual([
			"user:u1",
			"assistant:msg_1:0",
			"turn:1",
			"user:u4",
			"assistant:msg_4:0",
			"turn:4",
		]);
		const live = conversation.reading().transcript;
		await conversation.stop();

		const writes = host.inLog.length;
		const again = conversationWith({
			host,
			adapter: new ClaudeAdapter("boot-b"),
		});
		again.start();
		await settle();
		expect(again.reading().transcript).toEqual(live);
		expect(host.inLog).toHaveLength(writes);
		await again.stop();
	});

	it("refuses while a turn runs, saying to stop it first, and writes nothing", async () => {
		const { host, conversation, cli } = await turns(["first", "second"]);
		cli.hold = true;
		await conversation.submit("third", []);
		await settle();
		const writes = host.inLog.length;
		expect(
			await drawnAs(conversation.rewind(entryId("user:u1"))),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"止めてから巻き戻してください。",
			) as string,
		});
		expect(host.inLog).toHaveLength(writes);
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});

	it("refuses when the CLI cannot take turns back", async () => {
		const { host, conversation } = await turns(["first", "second"], "2.1.0");
		expect(
			await drawnAs(conversation.rewind(entryId("user:u2"))),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"このエージェントの CLI はターンを取り消せない",
			) as string,
		});
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});

	it("refuses while messages of the person's are held", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		await conversation.submit("held", []);
		// Its write fails as the turn ends: idle, with a message held.
		host.refuseWrite = "message";
		endTurn(host);
		await settle();
		expect(conversation.reading().transcript.pending).toHaveLength(1);
		expect(
			await drawnAs(conversation.rewind(entryId("user:u1"))),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"送るか取り除いてから巻き戻してください。",
			) as string,
		});
		await conversation.stop();
	});

	it("is the rewind's failure when the host does not start the CLI again, and leaves the conversation usable", async () => {
		const { host, conversation } = await turns(["first", "second"]);
		host.refuseRestart = true;
		await expect(conversation.rewind(entryId("user:u2"))).rejects.toThrow(
			"the fake host did not start its CLI again",
		);
		expect(ids(conversation)).toContain("user:u2");
		await conversation.submit("third", []);
		await settle();
		expect(ids(conversation)).toContain("user:u3");
		await conversation.stop();
	});

	it("holds the person's words while the CLI is started again, and refuses every other input", async () => {
		const { host, conversation } = await turns(["first", "second"]);
		// The host takes the restart, but no new CLI answers yet.
		const answer = host.onWrite;
		host.onWrite = () => undefined;
		const rewind = conversation.rewind(entryId("user:u2"));
		await settle();
		expect(
			await drawnAs(conversation.command({ kind: "interrupt" })),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining("エージェントが準備中のため") as string,
		});
		await conversation.submit("meanwhile", []);
		expect(
			conversation.reading().transcript.pending.map((each) => each.text),
		).toEqual(["meanwhile"]);
		// The new CLI answers the greeting it was sent: the rewind is over, and
		// the held message is written.
		host.onWrite = answer;
		const greeting = host.inLog.at(-1)!.line;
		answer(greeting);
		expect(await rewind).toBe("rewound");
		await settle();
		expect(conversation.reading().transcript.pending).toEqual([]);
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.text] : [],
				),
		).toEqual(["first", "meanwhile"]);
		await conversation.stop();
	});

	it("rejects when the conversation stops before the CLI has taken the turns back", async () => {
		const { host, conversation } = await turns(["first", "second"]);
		host.onWrite = () => undefined;
		const rewind = conversation.rewind(entryId("user:u2"));
		await settle();
		await conversation.stop();
		expect(await drawnAs(rewind)).toMatchObject({
			code: "conversation_stopped",
			detail: "CLI がターンを取り消す前に会話が止まりました。",
		});
	});

	it("rejects nothing when the CLI's end is what stopped it, which the conversation says", async () => {
		const { host, conversation } = await turns(["first", "second"]);
		host.onWrite = () => undefined;
		const rewind = conversation.rewind(entryId("user:u2"));
		await settle();
		host.print(overMark({ kind: "exited", code: 1, stderrTail: "boom" }));
		// The CLI was started again before the message: it is gone, and its
		// words are given back.
		expect(await rewind).toBe("rewound");
		await settle();
		expect(conversation.facts().observation.failure).toBeDefined();
		await conversation.stop();
	});
});

describe("restarting a conversation its CLI stopped", () => {
	it("starts the CLI again on the same session once it was signed out, goes on with the refused turn, and takes input again", async () => {
		const { host, conversation } = await turns(["first"]);
		host.print(
			JSON.stringify({
				type: "assistant",
				message: {
					id: "msg_auth",
					role: "assistant",
					content: [
						{ type: "text", text: "Invalid API key · Please run /login" },
					],
				},
				parent_tool_use_id: null,
				session_id: "s-1",
				error: "authentication_failed",
			}),
		);
		endTurn(host);
		await settle();
		expect(conversation.reading().transcript.state).toMatchObject({
			phase: "broken",
			failure: { code: "not_signed_in" },
		});
		await conversation.restart();
		await settle();
		expect(host.restarts).toEqual([
			{ args: ["--resume", "s-1"], mark: [RESTART_MARK] },
		]);
		// Nothing is lost: the new CLI is told to go on from where the
		// provider refused it, as DevHub's words for the person.
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [[each.text, each.origin]] : [],
				),
		).toEqual([
			["first", "person"],
			[resumeAfterStopMessage("sign_in"), "after-stop"],
		]);
		expect(conversation.reading().transcript.state).toEqual({
			phase: "ready",
			turn: "none",
		});
		await conversation.submit("again", []);
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.text] : [],
				),
		).toEqual(["first", resumeAfterStopMessage("sign_in"), "again"]);
		await conversation.stop();
	});

	it("stands stopped again when the CLI started again is still not signed in: the refusal is read afresh", async () => {
		const { host, conversation } = await turns(["first"]);
		const refuse = () =>
			host.print(
				JSON.stringify({
					type: "assistant",
					message: {
						id: `msg_auth_${String(host.journal.length)}`,
						role: "assistant",
						content: [{ type: "text", text: "OAuth token has expired" }],
					},
					parent_tool_use_id: null,
					session_id: "s-1",
					error: "authentication_failed",
				}),
			);
		refuse();
		endTurn(host);
		await settle();
		const write = host.onWrite;
		host.onWrite = (line) => {
			const message = JSON.parse(line) as {
				type: string;
				uuid?: string;
				message?: { content: string };
			};
			if (message.type !== "user") return write(line);
			// The new CLI refuses the turn it is told to go on with.
			host.print(
				JSON.stringify({
					type: "user",
					message: { role: "user", content: message.message!.content },
					parent_tool_use_id: null,
					session_id: "s-1",
					uuid: "u-again",
				}),
			);
			refuse();
			endTurn(host);
		};
		await conversation.restart();
		await settle();
		expect(conversation.reading().transcript.state).toMatchObject({
			phase: "broken",
			failure: { code: "not_signed_in" },
		});
		await conversation.stop();
	});

	it("goes on, once, with a turn refused for want of credit", async () => {
		const { host, cli, conversation } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		host.print(
			JSON.stringify({
				type: "assistant",
				message: {
					id: "msg_credit",
					role: "assistant",
					content: [{ type: "text", text: "Credit balance is too low" }],
				},
				parent_tool_use_id: null,
				session_id: "s-1",
				error: "billing_error",
			}),
		);
		host.print(
			JSON.stringify({
				type: "result",
				num_turns: 1,
				subtype: "success",
				is_error: true,
				duration_ms: 100,
				result: "Credit balance is too low",
				session_id: "s-1",
			}),
		);
		await settle();
		expect(conversation.facts().observation.lastTurn?.stopped).toEqual({
			kind: "credit",
			entry: expect.any(String),
		});
		await conversation.restart({ limitLifted: true });
		await settle();
		endTurn(host);
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.origin] : [],
				),
		).toEqual(["person", "person", "after-stop"]);
		await conversation.stop();
	});

	it("goes on with a turn that failed for any other reason once its CLI is started again", async () => {
		const { host, conversation } = await turns(["first"]);
		const write = host.onWrite;
		let refused = false;
		host.onWrite = (line) => {
			const message = JSON.parse(line) as {
				type: string;
				message?: { content: string };
			};
			if (message.type !== "user" || refused) return write(line);
			refused = true;
			// The provider fails the turn: a result that is an error.
			host.print(
				JSON.stringify({
					type: "user",
					message: { role: "user", content: message.message!.content },
					parent_tool_use_id: null,
					session_id: "s-1",
					uuid: "u-fail",
				}),
			);
			host.print(
				JSON.stringify({
					type: "result",
					num_turns: 1,
					subtype: "error_during_execution",
					is_error: true,
					duration_ms: 100,
					result: "API Error: 500 Internal server error",
					session_id: "s-1",
				}),
			);
		};
		await conversation.submit("second", []);
		await settle();
		expect(conversation.reading().transcript.state).toEqual({
			phase: "ready",
			turn: "none",
		});
		expect(conversation.facts().observation.standing).toMatchObject({
			stop: { kind: "failed" },
		});
		await conversation.restart();
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [[each.text, each.origin]] : [],
				)
				.at(-1),
		).toEqual([resumeAfterStopMessage("failed"), "after-stop"]);
		expect(conversation.facts().observation.standing).toEqual({ at: "rest" });
		await conversation.stop();
	});

	describe("with something in the way of the words that go on", () => {
		/** The next message, not the greeting before it, is refused. */
		const refuseMessage = (host: FakeHost) => {
			const write = host.write.bind(host);
			host.write = (line, afterOffset, at) => {
				if (line.includes('"type":"user"')) {
					host.write = write;
					host.refuseWrite = true;
				}
				return write(line, afterOffset, at);
			};
		};
		/** A conversation whose turn failed, its CLI started again; a message the person sent meanwhile did not go. */
		async function restarted() {
			const { host, cli, conversation } = await turns([]);
			cli.hold = true;
			await conversation.submit("first", []);
			await settle();
			cli.hold = false;
			host.print(
				JSON.stringify({
					type: "result",
					num_turns: 1,
					subtype: "error_during_execution",
					is_error: true,
					duration_ms: 100,
					result: "API Error: 500 Internal server error",
					session_id: "s-1",
				}),
			);
			await settle();
			expect(conversation.facts().observation.standing).toMatchObject({
				stop: { kind: "failed" },
			});
			refuseMessage(host);
			const restarting = conversation.restart();
			await conversation.send({ id: newPendingId(), text: "lost", images: [] });
			await restarting;
			await settle();
			const [stands] = conversation.reading().transcript.pending;
			expect(stands?.state.kind).toBe("stands");
			const said = () =>
				conversation
					.reading()
					.transcript.entries.flatMap((each) =>
						each.kind === "user" ? [each.text] : [],
					);
			expect(said()).toEqual(["first"]);
			return { host, conversation, stands: stands!.id, said };
		}

		it("says them once it is out of the way", async () => {
			const { conversation, stands, said } = await restarted();
			await conversation.removePending(stands);
			await settle();
			expect(said()).toEqual(["first", resumeAfterStopMessage("failed")]);
			await conversation.stop();
		});

		it("does not say them once the person has gone on in their own words", async () => {
			const { conversation, stands, said } = await restarted();
			await conversation.sendPendingNow(stands);
			await settle();
			expect(said()).toEqual(["first", "lost"]);
			await conversation.stop();
		});

		it("leaves the stop standing, and says so on the log, when they could not be written then", async () => {
			const { host, conversation, stands, said } = await restarted();
			const logged = vi.spyOn(console, "error").mockReturnValue(undefined);
			refuseMessage(host);
			await conversation.removePending(stands);
			await settle();
			expect(said()).toEqual(["first"]);
			expect(conversation.facts().observation.standing).toMatchObject({
				stop: { kind: "failed" },
			});
			expect(logged).toHaveBeenCalledWith(
				expect.stringContaining("after a stop were not sent"),
				expect.any(String),
			);
			logged.mockRestore();
			await conversation.stop();
		});
	});

	it("writes nothing more after a restart of a conversation that was not stopped for want of a sign-in", async () => {
		const { conversation } = await turns(["first"]);
		await conversation.restart();
		await settle();
		expect(
			conversation
				.reading()
				.transcript.entries.flatMap((each) =>
					each.kind === "user" ? [each.text] : [],
				),
		).toEqual(["first"]);
		await conversation.stop();
	});

	it("is refused, saying why, once DevHub stopped reading the journal", async () => {
		const { host, conversation } = await turns(
			["first"],
			undefined,
			new BrittleAdapter("boot-a"),
		);
		host.print(BRITTLE_LINE);
		await settle();
		expect(await drawnAs(conversation.restart())).toMatchObject({
			code: "conversation_stopped",
			detail: expect.stringMatching(
				/再び始めた CLI を追えません: assistant.message.content/,
			) as string,
		});
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});
});

describe("going on with another session", () => {
	it("refuses while a turn runs, saying to stop it first", async () => {
		const { host, conversation, cli } = await turns(["first"]);
		cli.hold = true;
		await conversation.submit("second", []);
		await settle();
		expect(
			await drawnAs(conversation.resumeSession(sessionId("s-other"), [])),
		).toMatchObject({
			code: "conversation_refused",
			detail: expect.stringContaining(
				"止めてから別のセッションに移ってください。",
			) as string,
		});
		expect(host.restarts).toEqual([]);
		await conversation.stop();
	});

	it("rejects, as the conversation having stopped, when it stops before the CLI is on the other session", async () => {
		const { host, conversation } = await turns(["first"]);
		host.onWrite = () => undefined;
		const resumed = conversation.resumeSession(sessionId("s-other"), []);
		await settle();
		await conversation.stop();
		expect(await drawnAs(resumed)).toMatchObject({
			code: "conversation_stopped",
			detail: expect.stringContaining(
				"セッション s-other に移る前に会話が止まりました",
			) as string,
		});
	});
});
