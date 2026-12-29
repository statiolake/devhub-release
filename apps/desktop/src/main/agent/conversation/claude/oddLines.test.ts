/** What Claude says that DevHub does not know or cannot follow. */

import { anAgentId } from "../../../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import {
	assistantLine,
	configure,
	echo,
	entry,
	init,
	inTurn,
	json,
	perform,
	result,
	SESSION,
	skippedLines,
	stillGoesOn,
	stream,
	toolResult,
	toolUse,
} from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { claudeHistoryLines } from "./history.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import { forkActivity } from "../../../orchestrator/forkTurn.js";
import { entryView } from "../../../cli/tell/words/conversation.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { conversationStatus } from "../../../../model/conversationReadings.js";
import type { NoticeEntry, ToolEntry } from "../../../../model/conversation.js";

describe("what DevHub does not know", () => {
	it("is a warning notice carrying the raw event, once per kind of event", () => {
		const adapter = inTurn();
		const raw = { type: "hologram", payload: 1 };
		adapter.received(json(raw));
		adapter.received(json({ type: "hologram", payload: 2 }));
		const notices = adapter.transcript.entries.filter(
			(each) => each.kind === "notice",
		);
		expect(notices).toEqual([
			{
				kind: "notice",
				id: expect.any(String),
				parent: null,
				level: "warning",
				text: NOTICE_WORDS.unread("Claude").text,
				detail: `claude 2.1.0 printed a "hologram" event DevHub does not know\n\n${JSON.stringify(raw, null, 2)}`,
			},
		]);
		expect(conversationStatus(adapter.transcript)).toBe("working");
	});

	it("covers stream events, deltas and content blocks", () => {
		const adapter = inTurn();
		adapter.received(stream({ type: "message_start", message: { id: "m" } }));
		adapter.received(
			stream({
				type: "content_block_start",
				index: 0,
				content_block: { type: "text", text: "" },
			}),
		);
		adapter.received(
			stream({
				type: "content_block_delta",
				index: 0,
				delta: { type: "sparkle_delta" },
			}),
		);
		adapter.received(stream({ type: "novel_event" }));
		adapter.received(
			assistantLine("m", [
				{ type: "text", text: "" },
				{ type: "hologram_block" },
			]),
		);
		const texts = adapter.transcript.entries
			.filter((each): each is NoticeEntry => each.kind === "notice")
			.map((each) => noticeAccount(each));
		expect(texts).toEqual([
			'claude 2.1.0 printed a "delta/sparkle_delta" event DevHub does not know',
			'claude 2.1.0 printed a "stream_event/novel_event" event DevHub does not know',
			'claude 2.1.0 printed a "content/hologram_block" event DevHub does not know',
		]);
	});

	it("is, for a system event, a quiet report of the event, once per subtype, with the event under it", () => {
		const adapter = inTurn();
		const raw = {
			type: "system",
			subtype: "weather",
			forecast: "sunny",
			session_id: "s",
		};
		adapter.received(json(raw));
		adapter.received(json({ ...raw, forecast: "rain" }));
		const notices = adapter.transcript.entries.filter(
			(each) => each.kind === "notice",
		);
		expect(notices).toEqual([
			{
				kind: "notice",
				id: expect.any(String),
				parent: null,
				level: "info",
				text: NOTICE_WORDS.undrawn("Claude").text,
				detail: `claude 2.1.0 reported \`weather\`\n\n${JSON.stringify(raw, null, 2)}`,
			},
		]);
	});

	it("knows claude 2.1.328's other events: says some, and passes the rest over quietly", () => {
		const adapter = inTurn();
		const system = (subtype: string, rest: object = {}) =>
			adapter.received(
				json({ type: "system", subtype, session_id: "s", uuid: "u", ...rest }),
			);
		system("notification", {
			key: "k",
			text: "Update available",
			priority: "low",
		});
		system("memory_saved", { written_paths: ["/a", "/b"] });
		system("agents_killed");
		system("session_writes_lost", {
			error_code: "ENOSPC",
			lost: ["transcript"],
		});
		for (const quiet of [
			"api_error",
			"task_summary",
			"post_turn_summary",
			"session_state_changed",
			"session_title_changed",
			"task_list_statuses",
			"turn_preempted",
			"commands_changed",
			"ui_toast",
			"ui_some_future_pane",
		])
			system(quiet);
		for (const type of ["keep_alive", "command_lifecycle", "tool_use_summary"])
			adapter.received(json({ type, session_id: "s" }));
		const notices = adapter.transcript.entries.flatMap((each) =>
			each.kind === "notice" ? [[each.level, noticeAccount(each)]] : [],
		);
		expect(notices).toEqual([
			["info", "Update available"],
			["info", "Saved 2 memories"],
			["info", NOTICE_WORDS.backgroundAgentsStopped().text],
			[
				"error",
				"Claude could not save this session (ENOSPC): a resume may miss its last lines.",
			],
		]);
	});

	it("skips a system event without a subtype, says so once, and goes on", () => {
		const adapter = inTurn();
		adapter.received(json({ type: "system", session_id: "s" }));
		adapter.received(json({ type: "system", session_id: "s" }));
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining('a "system" line'),
		]);
		stillGoesOn(adapter);
	});

	it("is not raised for the events DevHub knows and does not use", () => {
		const adapter = inTurn();
		adapter.received(json({ type: "prompt_suggestion", suggestion: "next" }));
		adapter.received(
			json({
				type: "tool_progress",
				tool_use_id: "t",
				tool_name: "Bash",
				elapsed_time_seconds: 3,
			}),
		);
		adapter.received(stream({ type: "ping" }));
		// A SessionStart hook reports itself even without --include-hook-events,
		// and what it says is the owner's own configuration, not the conversation.
		adapter.received(
			json({
				type: "system",
				subtype: "hook_started",
				hook_id: "h",
				hook_name: "SessionStart:startup",
			}),
		);
		adapter.received(
			json({ type: "system", subtype: "hook_progress", hook_id: "h" }),
		);
		adapter.received(
			json({
				type: "system",
				subtype: "hook_response",
				hook_id: "h",
				output: "private",
			}),
		);
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toEqual([]);
	});

	it("includes a control request DevHub does not serve: it is refused at once, so the CLI does not wait", () => {
		const adapter = inTurn();
		const step = adapter.received(
			json({
				type: "control_request",
				request_id: "cli-7",
				request: { subtype: "hook_callback", callback_id: "h" },
			}),
		);
		expect(step.replies.map((line) => JSON.parse(line))).toEqual([
			{
				type: "control_response",
				response: {
					subtype: "error",
					request_id: "cli-7",
					error: "DevHub does not serve hook_callback",
				},
			},
		]);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "warning",
		});
		expect(adapter.sent(step.replies[0]!).events).toEqual([]);
	});
});

describe("a line DevHub cannot follow", () => {
	it("of a known type in the wrong shape is skipped, said with the path and the CLI version", () => {
		const adapter = inTurn();
		const line = json({
			type: "assistant",
			message: { id: "m", content: "not an array" },
		});
		const step = adapter.received(line);
		expect(step.events).toEqual([
			{
				type: "entry",
				entry: expect.objectContaining({
					kind: "notice",
					level: "warning",
					detail: expect.stringContaining(
						"assistant.message.content: expected an array (CLI 2.1.0)",
					),
					text: NOTICE_WORDS.skipped("Claude").text,
				}),
			},
		]);
		stillGoesOn(adapter);
	});

	it("that is not JSON is skipped, and the conversation goes on", () => {
		const adapter = inTurn();
		adapter.received("{half a line");
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining("line: expected a line of JSON"),
		]);
		stillGoesOn(adapter);
	});

	it("is said once per kind, however often it comes, and each is logged with how many came", () => {
		const adapter = inTurn();
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		for (let each = 0; each < 3; each += 1) adapter.received("nope");
		adapter.received(json({ type: "system", session_id: "s" }));
		const logged = warn.mock.calls.map(([line]) => String(line));
		warn.mockRestore();
		expect(logged).toEqual([
			expect.stringMatching(/"\(not JSON\)" line .*DevHub skipped it$/u),
			expect.stringMatching(/skipped it \(2 of this kind so far\)$/u),
			expect.stringMatching(/skipped it \(3 of this kind so far\)$/u),
			expect.stringMatching(/"system" line .*DevHub skipped it$/u),
		]);
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining("Later ones of this kind are skipped too"),
			expect.stringContaining('a "system" line'),
		]);
		expect(() => adapter.sent("{}")).toThrow(/sent line/);
	});

	it("never leaves the adapter spent: everything further is taken", () => {
		const adapter = inTurn();
		adapter.received("nope");
		expect(() => adapter.encode({ kind: "interrupt" })).not.toThrow();
		stillGoesOn(adapter);
	});

	it("includes a delta for a block that never started: stepped past, the complete message draws it", () => {
		const adapter = inTurn();
		adapter.received(stream({ type: "message_start", message: { id: "m" } }));
		adapter.received(
			stream({
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: "x" },
			}),
		);
		adapter.received(assistantLine("m", [{ type: "text", text: "whole" }]));
		expect(entry(adapter, "assistant:m:0")).toMatchObject({
			blocks: [{ kind: "text", markdown: "whole" }],
		});
		expect(skippedLines(adapter)).toEqual([]);
		stillGoesOn(adapter);
	});

	it("includes a block with no message around it: stepped past", () => {
		const adapter = inTurn();
		adapter.received(
			stream({
				type: "content_block_start",
				index: 0,
				content_block: { type: "text", text: "" },
			}),
		);
		adapter.received(
			stream({
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: "x" },
			}),
		);
		expect(skippedLines(adapter)).toEqual([]);
		stillGoesOn(adapter);
	});

	it("includes a line in in.log that DevHub would never have written", () => {
		const adapter = inTurn();
		expect(() => adapter.sent(json({ type: "assistant" }))).toThrow(
			/sent line.type/,
		);
	});
});

describe("the CLI's other system events", () => {
	function system(
		subtype: string,
		fields: Record<string, unknown> = {},
	): string {
		return json({ type: "system", subtype, session_id: SESSION, ...fields });
	}

	function notices(adapter: ClaudeAdapter): [string, string][] {
		return adapter.transcript.entries.flatMap((each) =>
			each.kind === "notice" ? [[each.level, noticeAccount(each)]] : [],
		);
	}

	it("are drawn as what each says, or left out by a rule, never as an event DevHub does not know", () => {
		const adapter = inTurn();
		for (const line of [
			system("turn_duration", { durationMs: 1200, messageCount: 4 }),
			system("thinking_tokens", { tokens: 10 }),
			system("bridge_status", {
				content: "Remote Control on",
				url: "https://example.com/x",
			}),
			system("stop_hook_summary", {
				hookCount: 1,
				hookInfos: [{ command: "true", durationMs: 3 }],
				hookErrors: [],
				preventedContinuation: false,
				hasOutput: false,
				level: "info",
			}),
			system("away_summary", {
				content: "You were away; the tests were fixed.",
			}),
			system("informational", {
				content: "Auto-update installed.",
				level: "info",
			}),
			system("informational", { content: "Low disk space.", level: "warning" }),
			system("model_refusal_no_fallback", {
				content: "The model declined to answer.",
				level: "error",
				api_refusal_explanation: "policy",
			}),
			system("stop_hook_summary", {
				hookCount: 1,
				hookInfos: [],
				hookErrors: ["lint failed"],
				preventedContinuation: true,
				stopReason: "fix lint",
				hasOutput: true,
				level: "warning",
			}),
		])
			adapter.received(line);
		expect(notices(adapter)).toEqual([
			[
				"info",
				NOTICE_WORDS.awaySummary("You were away; the tests were fixed.").text,
			],
			["info", "Auto-update installed."],
			["warning", "Low disk space."],
			["error", "The model declined to answer."],
			["warning", "A stop hook failed: lint failed"],
		]);
	});

	describe("a model switch", () => {
		const PRIMARY = "claude-opus-5-5";
		const FALLBACK = "claude-opus-4-8";

		function onPrimary(): ClaudeAdapter {
			const adapter = new ClaudeAdapter("boot");
			adapter.received(init({ model: PRIMARY }));
			perform(adapter, {
				kind: "send",
				text: "go",
				images: [],
				origin: "person",
			});
			adapter.received(echo("go", "u-go"));
			return adapter;
		}

		function nextTurn(adapter: ClaudeAdapter, model: string): void {
			adapter.received(result());
			perform(adapter, {
				kind: "send",
				text: "again",
				images: [],
				origin: "person",
			});
			adapter.received(init({ model }));
			adapter.received(echo("again", "u-again"));
		}

		const shown = (adapter: ClaudeAdapter) =>
			adapter.transcript.session.model.current;

		it("after a refusal shows the fallback at once, says why, and stays on it for the session", () => {
			const adapter = onPrimary();
			adapter.received(
				assistantLine("msg_refused", [{ type: "text", text: "I" }], null, {
					message: {
						id: "msg_refused",
						role: "assistant",
						model: PRIMARY,
						content: [{ type: "text", text: "I" }],
					},
				}),
			);
			expect(shown(adapter)).toBe(PRIMARY);
			adapter.received(
				system("model_refusal_fallback", {
					uuid: "u-fallback",
					trigger: "refusal",
					direction: "retry",
					scope: "session",
					original_model: PRIMARY,
					fallback_model: FALLBACK,
					request_id: "req_1",
					api_refusal_category: "cyber",
					api_refusal_explanation: null,
					refused_user_message_uuid: "u-go",
					content: "Opus 5.5 declined. Switched to Opus 4.8.",
				}),
			);
			expect(shown(adapter)).toBe(FALLBACK);
			expect(adapter.transcript.state).toMatchObject({ turn: "running" });
			expect(notices(adapter)).toEqual([
				[
					"warning",
					`Switched from ${PRIMARY} to ${FALLBACK}: ${PRIMARY} refused the answer (safety classifier, category cyber). The session continues on ${FALLBACK}.`,
				],
			]);
			nextTurn(adapter, FALLBACK);
			expect(shown(adapter)).toBe(FALLBACK);
		});

		it("after a subagent's refusal leaves the session's model as it was", () => {
			const adapter = onPrimary();
			adapter.received(
				system("model_refusal_fallback", {
					trigger: "refusal",
					direction: "retry",
					scope: "local",
					original_model: PRIMARY,
					fallback_model: FALLBACK,
					request_id: null,
					api_refusal_category: null,
					content: "This response was generated by Opus 4.8 instead.",
				}),
			);
			expect(shown(adapter)).toBe(PRIMARY);
			expect(notices(adapter)).toEqual([
				[
					"warning",
					`A subagent's answer came from ${FALLBACK}: ${PRIMARY} refused it (safety classifier). The session model is unchanged.`,
				],
			]);
		});

		it("for an overloaded model lasts the turn: the next turn shows the model the CLI names", () => {
			const adapter = onPrimary();
			adapter.received(
				system("model_fallback", {
					trigger: "overloaded",
					original_model: PRIMARY,
					fallback_model: FALLBACK,
					content: "Opus 5.5 is overloaded. Switched to Opus 4.8.",
				}),
			);
			expect(shown(adapter)).toBe(FALLBACK);
			expect(notices(adapter)).toEqual([
				[
					"warning",
					`Switched from ${PRIMARY} to ${FALLBACK} for this turn: ${PRIMARY} was overloaded. The next turn tries ${PRIMARY} again.`,
				],
			]);
			nextTurn(adapter, PRIMARY);
			expect(shown(adapter)).toBe(PRIMARY);
		});

		it("by a consent gate shows the fallback for the session", () => {
			const adapter = onPrimary();
			adapter.received(
				system("model_consent_fallback", {
					choice: "cancelled",
					original_model: PRIMARY,
					fallback_model: FALLBACK,
					persisted_as_default: false,
					content: "Switched to Opus 4.8.",
				}),
			);
			expect(shown(adapter)).toBe(FALLBACK);
			expect(notices(adapter)).toEqual([
				[
					"warning",
					`Switched from ${PRIMARY} to ${FALLBACK}: its prompt was dismissed. The session continues on ${FALLBACK}.`,
				],
			]);
		});

		it("with no notice is shown from the model a top-level message answered with", () => {
			const adapter = onPrimary();
			const said = (id: string, model: string, parent: string | null = null) =>
				adapter.received(
					assistantLine(id, [], parent, {
						message: {
							id,
							role: "assistant",
							model,
							content: [{ type: "text", text: "hi" }],
						},
					}),
				);
			// The same model under another name moves nothing.
			said("msg_a", `${PRIMARY}-20261001`);
			expect(shown(adapter)).toBe(PRIMARY);
			// A subagent's model and the CLI's own messages are not the session's.
			said("msg_b", "claude-haiku-4-5", "toolu_agent");
			said("msg_c", "<synthetic>");
			expect(shown(adapter)).toBe(PRIMARY);
			said("msg_d", FALLBACK);
			expect(shown(adapter)).toBe(FALLBACK);
			expect(notices(adapter)).toEqual([]);
		});

		// The refused partial: a text block and a call, under uuids of one
		// message (derived per block, alike in their first 24 characters).
		const REFUSED_TEXT = "11111111-2222-4333-8444-000000000001";
		const REFUSED_CALL = "11111111-2222-4333-8444-000000000002";
		const refusedLines = (): string[] => [
			assistantLine("msg_refused", [], null, {
				uuid: REFUSED_TEXT,
				message: {
					id: "msg_refused",
					role: "assistant",
					model: PRIMARY,
					content: [{ type: "text", text: "Here is the exploit" }],
					usage: { input_tokens: 10, output_tokens: 90_000 },
				},
			}),
			assistantLine("msg_refused", [], null, {
				uuid: REFUSED_CALL,
				message: {
					id: "msg_refused",
					role: "assistant",
					model: PRIMARY,
					content: [toolUse("toolu_refused", "Bash", { command: "nmap" })],
					usage: { input_tokens: 10, output_tokens: 90_000 },
				},
			}),
		];
		const retraction = (): string =>
			system("model_refusal_fallback", {
				trigger: "refusal",
				direction: "retry",
				scope: "session",
				original_model: PRIMARY,
				fallback_model: FALLBACK,
				request_id: "req_1",
				api_refusal_category: "cyber",
				retracted_message_uuids: [REFUSED_TEXT, REFUSED_CALL],
				refused_user_message_uuid: "u-go",
				content: "Switched to Opus 4.8.",
			});
		const answerLine = (): string =>
			assistantLine("msg_answer", [], null, {
				uuid: "99999999-2222-4333-8444-000000000001",
				message: {
					id: "msg_answer",
					role: "assistant",
					model: FALLBACK,
					content: [{ type: "text", text: "I can't help with that." }],
					usage: { input_tokens: 10, output_tokens: 5 },
				},
			});
		const ids = (adapter: ClaudeAdapter) =>
			adapter.transcript.entries.map((each) => each.id);

		function retracted(): { adapter: ClaudeAdapter; lines: string[] } {
			const adapter = onPrimary();
			const before = adapter.received(
				assistantLine("msg_before", [], null, {
					uuid: "00000000-aaaa-4333-8444-000000000001",
					message: {
						id: "msg_before",
						role: "assistant",
						model: PRIMARY,
						content: [{ type: "text", text: "Looking." }],
						usage: { input_tokens: 10, output_tokens: 20 },
					},
				}),
			);
			void before;
			const lines = [...refusedLines(), retraction(), answerLine()];
			for (const line of lines) adapter.received(line);
			return { adapter, lines };
		}

		it("takes the refused partial answer out of the conversation, folded into the notice", () => {
			const adapter = onPrimary();
			for (const line of refusedLines()) adapter.received(line);
			expect(ids(adapter)).toContain("tool:toolu_refused");
			expect(adapter.transcript.usage?.contextTokens).toBe(90_010);
			adapter.received(retraction());
			expect(ids(adapter)).not.toContain("assistant:msg_refused:0");
			expect(ids(adapter)).not.toContain("tool:toolu_refused");
			const notice = adapter.transcript.entries.find(
				(each): each is NoticeEntry => each.kind === "notice",
			);
			expect(notice?.folded?.map((each) => each.id)).toEqual([
				"assistant:msg_refused:0",
				"tool:toolu_refused",
			]);
			// The refused message's size is not the conversation's.
			expect(adapter.transcript.usage?.contextTokens).toBeUndefined();
			// What the CLI says of the call afterwards is not drawn either.
			adapter.received(toolResult("toolu_refused", "tombstoned"));
			expect(ids(adapter)).not.toContain("tool:toolu_refused");
			expect(skippedLines(adapter)).toEqual([]);
			adapter.received(answerLine());
			expect(adapter.transcript.usage?.contextTokens).toBe(15);
			const last = adapter.transcript.entries.findLast(
				(each) => each.kind === "assistant",
			);
			expect(last).toMatchObject({
				blocks: [{ kind: "text", markdown: "I can't help with that." }],
			});
		});

		it("goes back to the size the conversation had before the refused message", () => {
			const { adapter } = retracted();
			expect(adapter.transcript.usage?.contextTokens).toBe(15);
			const fresh = onPrimary();
			fresh.received(
				assistantLine("msg_before", [], null, {
					message: {
						id: "msg_before",
						role: "assistant",
						model: PRIMARY,
						content: [{ type: "text", text: "Looking." }],
						usage: { input_tokens: 10, output_tokens: 20 },
					},
				}),
			);
			for (const line of refusedLines()) fresh.received(line);
			fresh.received(retraction());
			expect(fresh.transcript.usage?.contextTokens).toBe(30);
		});

		it("reads the same when the journal is replayed", () => {
			const { adapter: live, lines } = retracted();
			const replayed = onPrimary();
			replayed.received(
				assistantLine("msg_before", [], null, {
					uuid: "00000000-aaaa-4333-8444-000000000001",
					message: {
						id: "msg_before",
						role: "assistant",
						model: PRIMARY,
						content: [{ type: "text", text: "Looking." }],
						usage: { input_tokens: 10, output_tokens: 20 },
					},
				}),
			);
			for (const line of lines) replayed.received(line);
			expect(replayed.transcript).toEqual(live.transcript);
			expect(ids(replayed)).not.toContain("tool:toolu_refused");
		});

		it("is left out of what `agent read` and a fork's summary read", () => {
			const { adapter } = retracted();
			const texts = adapter.transcript.entries.flatMap((each) =>
				each.kind === "assistant"
					? each.blocks.flatMap((block) =>
							block.kind === "text" ? [block.markdown] : [],
						)
					: [],
			);
			expect(texts).toEqual(["Looking.", "I can't help with that."]);
			// `agent read`'s lines: the notice, never the refused words.
			const read = adapter.transcript.entries
				.map((each) => entryView(each, true, anAgentId("a1"))?.text)
				.filter((line) => line !== undefined)
				.join("\n");
			expect(read).toContain("I can't help with that.");
			expect(read).toContain(
				NOTICE_WORDS.modelSwitched(PRIMARY, FALLBACK).text,
			);
			expect(read).not.toContain("exploit");
			expect(read).not.toContain("nmap");
			expect(forkActivity(adapter.transcript.entries)).toBe(
				"I can't help with that.",
			);
		});

		it("takes it out of a resumed session too, from the session file's own record", () => {
			const record = (fields: Record<string, unknown>) =>
				json({
					isSidechain: false,
					sessionId: SESSION,
					timestamp: "2026-11-18T10:00:00.000Z",
					...fields,
				});
			const file = [
				record({
					type: "user",
					uuid: "u1",
					parentUuid: null,
					message: { role: "user", content: "scan it" },
				}),
				record({
					type: "assistant",
					uuid: REFUSED_TEXT,
					parentUuid: "u1",
					message: {
						id: "msg_refused",
						role: "assistant",
						model: PRIMARY,
						content: [{ type: "text", text: "Here is the exploit" }],
					},
				}),
				record({
					type: "system",
					subtype: "model_refusal_fallback",
					uuid: "s1",
					parentUuid: REFUSED_TEXT,
					trigger: "refusal",
					direction: "retry",
					scope: "session",
					content: "Switched to Opus 4.8.",
					level: "warning",
					originalModel: PRIMARY,
					fallbackModel: FALLBACK,
					requestId: "req_1",
					apiRefusalCategory: "cyber",
					retractedMessageUuids: [REFUSED_TEXT],
				}),
				record({
					type: "assistant",
					uuid: "a2",
					parentUuid: "s1",
					message: {
						id: "msg_answer",
						role: "assistant",
						model: FALLBACK,
						content: [{ type: "text", text: "I can't help with that." }],
					},
				}),
			].join("\n");
			const adapter = new ClaudeAdapter("boot");
			for (const line of claudeHistoryLines(SESSION, file))
				adapter.received(line);
			expect(ids(adapter)).not.toContain("assistant:msg_refused:0");
			const notice = adapter.transcript.entries.find(
				(each): each is NoticeEntry => each.kind === "notice",
			);
			expect(notice && noticeAccount(notice)).toContain(
				`Switched from ${PRIMARY} to ${FALLBACK}`,
			);
			expect(notice?.folded?.map((each) => each.id)).toEqual([
				"assistant:msg_refused:0",
			]);
			expect(adapter.transcript.session.model.current).toBe(FALLBACK);
		});

		it("does not undo a model picked here while the turn still answers on the old one", () => {
			const adapter = onPrimary();
			const [line] = configure(adapter, "model", "claude-sonnet-5");
			adapter.received(
				json({
					type: "control_response",
					response: {
						subtype: "success",
						request_id: JSON.parse(line!).request_id as string,
					},
				}),
			);
			expect(shown(adapter)).toBe("claude-sonnet-5");
			adapter.received(
				assistantLine("msg_old", [], null, {
					message: {
						id: "msg_old",
						role: "assistant",
						model: PRIMARY,
						content: [{ type: "text", text: "still here" }],
					},
				}),
			);
			expect(shown(adapter)).toBe("claude-sonnet-5");
		});
	});

	it("draw a change the CLI made to the repository as a quiet line saying what it did, on which branch", () => {
		const adapter = inTurn();
		const vcs = (fields: Record<string, unknown>) =>
			system("vcs_state_changed", {
				cwd: "/home/testuser/project",
				uuid: "u-vcs",
				...fields,
			});
		for (const line of [
			vcs({ kind: "push", branch: "main" }),
			vcs({ kind: "commit", branch: "feature" }),
			vcs({ kind: "merge", branch: "main" }),
			vcs({ kind: "rebase", branch: "topic" }),
			vcs({ kind: "commit" }),
			vcs({ kind: "stash", branch: "main" }),
			vcs({ kind: "tag" }),
		])
			adapter.received(line);
		expect(notices(adapter)).toEqual([
			["info", NOTICE_WORDS.pushed("main").text],
			["info", NOTICE_WORDS.committed("feature").text],
			["info", NOTICE_WORDS.merged("main").text],
			["info", NOTICE_WORDS.rebased("topic").text],
			// With no branch, or a kind DevHub has no sentence for: that the
			// repository changed, and which kind as the detail.
			["info", "vcs_state_changed: commit"],
			["info", "vcs_state_changed: stash on main"],
			["info", "vcs_state_changed: tag"],
		]);
	});

	it("draw a repository change read back from a session file the same way", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(
			json({
				type: "devhub_history",
				record: {
					type: "system",
					subtype: "vcs_state_changed",
					kind: "push",
					branch: "main",
					cwd: "/home/testuser/project",
				},
			}),
		);
		expect(notices(adapter)).toEqual([
			["info", NOTICE_WORDS.pushed("main").text],
		]);
	});

	it("skip a repository change that does not say its kind, and go on", () => {
		const adapter = inTurn();
		adapter.received(system("vcs_state_changed", { branch: "main" }));
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining("vcs_state_changed"),
		]);
		stillGoesOn(adapter);
	});

	it("draw a local command the CLI ran as that command and its output", () => {
		const adapter = inTurn();
		adapter.received(
			system("local_command", {
				content:
					"<command-name>/cost</command-name>\n<command-args></command-args>",
				level: "info",
			}),
		);
		adapter.received(
			system("local_command", {
				content:
					"<local-command-stdout>Total cost: $0.10</local-command-stdout>",
				level: "info",
			}),
		);
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "command"),
		).toMatchObject([{ line: "/cost", output: "Total cost: $0.10" }]);
		expect(notices(adapter)).toEqual([]);
	});

	it("end a task named only by its id, by the call task_started tied it to", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_bg", "Bash", {
					command: "npm run watch",
					run_in_background: true,
				}),
			]),
		);
		adapter.received(
			system("task_started", {
				task_id: "b7",
				tool_use_id: "toolu_bg",
				description: "watch",
			}),
		);
		adapter.received(
			system("task_notification", {
				task_id: "b7",
				status: "stopped",
				summary: "stopped",
			}),
		);
		expect((entry(adapter, "tool:toolu_bg") as ToolEntry).background).toEqual({
			state: "interrupted",
			summary: "stopped",
		});
	});

	it("run on from a command's result that names its background task, until news of the task ends it", () => {
		for (const input of [
			{ command: "npm run watch", run_in_background: true },
			// One that outran its timeout and was moved to the background.
			{ command: "npm run build" },
		]) {
			const adapter = inTurn();
			adapter.received(
				assistantLine("msg_bg", [toolUse("toolu_bg", "Bash", input)]),
			);
			adapter.received(
				json({
					type: "user",
					message: {
						role: "user",
						content: [
							{
								type: "tool_result",
								tool_use_id: "toolu_bg",
								content: "Moved to the background with ID: b5",
								is_error: false,
							},
						],
					},
					parent_tool_use_id: null,
					session_id: SESSION,
					tool_use_result: {
						stdout: "",
						stderr: "",
						interrupted: false,
						backgroundTaskId: "b5",
					},
				}),
			);
			expect(entry(adapter, "tool:toolu_bg")).toMatchObject({
				status: "succeeded",
				background: { state: "running", summary: undefined },
			});
			adapter.received(
				system("task_notification", {
					task_id: "b5",
					status: "completed",
					summary: "build finished",
				}),
			);
			expect((entry(adapter, "tool:toolu_bg") as ToolEntry).background).toEqual(
				{ state: "succeeded", summary: "build finished" },
			);
		}
	});

	it("end a background command read back from a session file, named only by its task id", () => {
		const adapter = new ClaudeAdapter("boot");
		const past = (record: Record<string, unknown>) =>
			adapter.received(json({ type: "devhub_history", record }));
		past({
			type: "assistant",
			uuid: "a1",
			message: {
				id: "m1",
				role: "assistant",
				content: [
					toolUse("toolu_bg", "Bash", {
						command: "sleep 9",
						run_in_background: true,
					}),
				],
			},
		});
		past({
			type: "user",
			uuid: "u1",
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "toolu_bg",
						content: "Running in the background with ID: b9",
					},
				],
			},
			tool_use_result: {
				stdout: "",
				stderr: "",
				interrupted: false,
				backgroundTaskId: "b9",
			},
		});
		past({
			type: "user",
			uuid: "u2",
			message: {
				role: "user",
				content:
					"<task-notification>\n<task-id>b9</task-id>\n<status>completed</status>\n<summary>sleep ended</summary>\n</task-notification>",
			},
		});
		expect((entry(adapter, "tool:toolu_bg") as ToolEntry).background).toEqual({
			state: "succeeded",
			summary: "sleep ended",
		});
	});
});
