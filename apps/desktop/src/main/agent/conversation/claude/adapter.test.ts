/**
 * Claude's stream-json, read into the normalized conversation and written
 * back from DevHub's commands.
 *
 * The two fixtures are whole turns in the order the lines happened; the rest
 * are single lines around a state built from them. The fixtures are
 * hand-written from the documented shapes (their headers say so) until stage
 * 0 puts captures of a real CLI beside them.
 */

import { hushed } from "../../../../model/console.testKit.js";
import { sessionId } from "../../../../model/ids.js";
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import {
	stream,
	askingForBash,
	assistantLine,
	configure,
	echo,
	entry,
	fixture,
	FIXTURES,
	init,
	inTurn,
	json,
	perform,
	play,
	result,
	SESSION,
	stillGoesOn,
	toolResult,
	toolUse,
	controlAnswer,
} from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { claudeHistoryLines } from "./history.js";
import { RESTART_MARK, resumeMark } from "../journalMarks.js";
import { noticeAccount } from "../noticeAccount.testKit.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { conversationStatus } from "../../../../model/conversationReadings.js";
import { TranscriptInvariantError } from "../../../../model/transcriptFold.js";
import type { ToolEntry } from "../../../../model/conversation.js";
import { aSend } from "../commands.testKit.js";

/** Claude's word that it did what `request` asked. */
const took = (adapter: ClaudeAdapter, request: string) =>
	adapter.received(controlAnswer(request));

describe("the handshake", () => {
	it("opens with an initialize request named by this boot of DevHub", () => {
		const adapter = new ClaudeAdapter("boot-a");
		expect(adapter.opening().map((line) => JSON.parse(line))).toEqual([
			{
				type: "control_request",
				request_id: "boot-a:1",
				request: { subtype: "initialize" },
			},
		]);
	});

	it("writes the same lines the permission fixture recorded", () => {
		const adapter = new ClaudeAdapter("boot-a");
		const recorded = fixture("claude-permission-turn.ndjson").filter(
			(each) => each.side === "sent",
		);
		expect(adapter.opening()).toEqual([recorded[0]!.line]);
	});

	it("is connecting until the CLI says it is up", () => {
		const adapter = new ClaudeAdapter("boot");
		expect(adapter.transcript.state).toEqual({ phase: "connecting" });
		adapter.received(init());
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("is ready on the initialize response too, whichever comes first", () => {
		const fresh = new ClaudeAdapter("boot");
		for (const line of fresh.opening()) fresh.sent(line);
		fresh.received(controlAnswer("boot:1", { commands: [], models: [] }));
		expect(fresh.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("says which of what the CLI lists are its built-in commands", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init({ slash_commands: ["review", "compact", "bug"] }));
		expect(
			adapter.transcript.session.commands
				.filter((command) => command.firstOnly === true)
				.map((command) => command.name),
		).toEqual(["compact", "bug"]);
	});

	it("learns the session from system/init: id, cwd, model, mode, version and commands", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		const { session } = adapter.transcript;
		expect(session.sessionId).toBe(SESSION);
		expect(session.cwd).toBe("/home/testuser/project");
		expect(session.agentVersion).toBe("2.1.0");
		expect(session.model.current).toBe("claude-sonnet-5");
		expect(session.mode.current).toBe("default");
		expect(session.mode.choices.map((each) => each.id)).toContain(
			"acceptEdits",
		);
		expect(session.commands).toEqual([
			{
				trigger: "/",
				name: "review",
				description: "",
				argumentHint: undefined,
				route: "message",
			},
			{
				trigger: "/",
				name: "model",
				description: "モデルを選ぶ",
				argumentHint: undefined,
				route: "model",
			},
			{
				trigger: "/",
				name: "effort",
				description: "推論の強さを選ぶ",
				argumentHint: undefined,
				route: "effort",
			},
			{
				trigger: "/",
				name: "permissions",
				description: "確認なしでできることを選ぶ",
				argumentHint: undefined,
				route: "mode",
			},
			{
				trigger: "/",
				name: "resume",
				description: "このワークスペースの以前のセッションを続ける",
				argumentHint: undefined,
				route: "resume",
			},
			{
				trigger: "/",
				name: "restart",
				description:
					"セッションを再起動する: CLI を始め直し、MCP サーバーにつなぎ直す",
				argumentHint: undefined,
				route: "restart",
			},
			{
				trigger: "/",
				name: "mcp",
				description: "MCP サーバー: 状態の確認、再接続、サインインなど",
				argumentHint: undefined,
				route: "mcp",
			},
		]);
	});
});

describe("context usage", () => {
	function withUsage(
		messageId: string,
		parent: string | null,
		model: string,
		usage: Record<string, number>,
	): string {
		return json({
			type: "assistant",
			message: {
				id: messageId,
				role: "assistant",
				model,
				content: [{ type: "text", text: "ok" }],
				usage,
			},
			parent_tool_use_id: parent,
			session_id: SESSION,
		});
	}

	it("is the latest top-level message's tokens, against the window the turn's result names for its model", () => {
		const adapter = inTurn();
		adapter.received(
			withUsage("m1", null, "claude-example-1", {
				input_tokens: 10,
				cache_creation_input_tokens: 1000,
				cache_read_input_tokens: 20_000,
				output_tokens: 90,
			}),
		);
		// Known as soon as the message is: before the turn has ended.
		expect(adapter.transcript.usage?.contextTokens).toBe(21_100);
		expect(adapter.transcript.usage?.contextWindow).toBeUndefined();
		adapter.received(
			result({
				modelUsage: {
					"claude-example-1": { contextWindow: 200_000 },
					"claude-example-small": { contextWindow: 100_000 },
				},
			}),
		);
		expect(adapter.transcript.usage).toMatchObject({
			contextTokens: 21_100,
			contextWindow: 200_000,
		});
	});
});

describe("the requests heard", () => {
	const usage = {
		input_tokens: 10,
		cache_creation_input_tokens: 1000,
		cache_read_input_tokens: 20_000,
		output_tokens: 3,
	};
	const answered = (id: string, parent: string | null, more: object = {}) =>
		json({
			type: "assistant",
			message: {
				id,
				role: "assistant",
				model: "claude-example-1",
				content: [{ type: "text", text: "ok" }],
				usage,
			},
			parent_tool_use_id: parent,
			session_id: SESSION,
			...more,
		});
	const used = {
		key: "m1",
		at: 7,
		model: "claude-example-1",
		session: SESSION,
		counts: {
			input: 10,
			output: 3,
			cacheRead: 20_000,
			cacheWrite5m: 1000,
			cacheWrite1h: 0,
		},
	};

	it("are said as each is answered, and again with all of its output once it is written", () => {
		const adapter = inTurn();
		adapter.received(
			stream({ type: "message_start", message: { id: "m1" } }),
			6,
		);
		expect(adapter.received(answered("m1", null), 7).used).toEqual([used]);
		// A subagent's between the two is its own.
		expect(
			adapter.received(answered("m2", "toolu_1"), 8).used?.[0],
		).toMatchObject({ key: "m2", subagent: "toolu_1" });
		expect(
			adapter.received(
				stream({
					type: "message_delta",
					delta: { stop_reason: "end_turn" },
					usage: { output_tokens: 250 },
				}),
				9,
			).used,
		).toEqual([{ ...used, counts: { ...used.counts, output: 250 } }]);
	});

	it("are at the CLI's own time for them, and none is said of a line read back with no time", () => {
		const adapter = inTurn();
		expect(adapter.received(answered("m1", null)).used).toBeUndefined();
		expect(
			adapter.received(
				answered("m2", null, { timestamp: "2026-11-13T09:00:00.000Z" }),
			).used?.[0]?.at,
		).toBe(Date.parse("2026-11-13T09:00:00.000Z"));
	});
});

describe("interrupting", () => {
	it("writes an interrupt control request", () => {
		const adapter = inTurn();
		const [line] = adapter.encode({ kind: "interrupt" });
		expect(JSON.parse(line!)).toEqual({
			type: "control_request",
			request_id: "boot:1",
			request: { subtype: "interrupt" },
		});
	});

	it("ends the running tool interrupted and the turn interrupted", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_1", "Bash", { command: "sleep 100" }),
			]),
		);
		perform(adapter, { kind: "interrupt" });
		took(adapter, "boot:1");
		adapter.received(
			toolResult("toolu_1", "[Request interrupted by user for tool use]", {
				isError: true,
			}),
		);
		adapter.received(
			result({ subtype: "error_during_execution", is_error: true, errors: [] }),
		);
		expect((entry(adapter, "tool:toolu_1") as ToolEntry).status).toBe(
			"interrupted",
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "interrupted",
		});
		expect(conversationStatus(adapter.transcript)).toBe("idle");
	});

	it("is asked of the session until the turn has ended, whenever the CLI answers the request", () => {
		const adapter = inTurn();
		expect(adapter.transcript.asked).toEqual([]);
		perform(adapter, { kind: "interrupt" });
		expect(adapter.transcript.asked).toEqual([{ control: "stop" }]);
		took(adapter, "boot:1");
		expect(adapter.transcript.asked).toEqual([{ control: "stop" }]);
		adapter.received(
			result({ subtype: "error_during_execution", is_error: true }),
		);
		expect(adapter.transcript.asked).toEqual([]);
	});

	it("refused, is asked no more, and the turn's end is its own", () => {
		const adapter = inTurn();
		perform(adapter, { kind: "interrupt" });
		adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "error",
					request_id: "boot:1",
					error: "not now",
				},
			}),
		);
		expect(adapter.transcript.asked).toEqual([]);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			text: NOTICE_WORDS.operationRefused("Claude", "").text,
		});
		adapter.received(
			result({ subtype: "error_during_execution", is_error: true }),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "failed",
		});
	});

	it("does not reach into the next turn", () => {
		const adapter = inTurn();
		perform(adapter, { kind: "interrupt" });
		adapter.received(
			result({ subtype: "error_during_execution", is_error: true }),
		);
		perform(adapter, aSend("again"));
		adapter.received(echo("again", "u2"));
		adapter.received(
			result({
				is_error: true,
				subtype: "error_max_turns",
				errors: ["Reached max turns"],
			}),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "failed",
			detail: "Reached max turns",
		});
	});
});

describe("a turn's end the transcript refuses", () => {
	it("leaves what it answered waiting and drops the turn's marks: the next end answers it, not interrupted", () => {
		const adapter = inTurn();
		perform(adapter, { kind: "interrupt" });
		took(adapter, "boot:1");
		const fold = adapter.fold;
		const apply = fold.apply.bind(fold);
		fold.apply = (event) => {
			if (event.type === "entry" && event.entry.kind === "turn-end") {
				fold.apply = apply;
				throw new TranscriptInvariantError("a test's refused end");
			}
			apply(event);
		};
		const warned = hushed("warn");
		let logged: string[];
		try {
			adapter.received(
				result({ subtype: "error_during_execution", is_error: true }),
			);
		} finally {
			logged = warned.mock.calls.map((call) => String(call[0]));
			warned.mockRestore();
		}
		expect(logged).toEqual([expect.stringMatching(/a test's refused end/u)]);
		expect(
			adapter.transcript.entries.some((each) => each.kind === "turn-end"),
		).toBe(false);
		// "go" was not answered: it is still the turn running.
		expect(adapter.transcript.state).toMatchObject({ turn: "running" });
		adapter.received(
			result({ subtype: "error_during_execution", is_error: true }),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "failed",
			answers: ["sent:1"],
		});
	});
});

describe("settings", () => {
	it("change the model with set_model, and the session follows once the CLI agrees", () => {
		const adapter = inTurn();
		const [line] = configure(adapter, "model", "opus");
		expect(JSON.parse(line!)).toEqual({
			type: "control_request",
			request_id: "boot:1",
			request: { subtype: "set_model", model: "opus" },
		});
		expect(adapter.transcript.session.model.current).toBe("claude-sonnet-5");
		expect(adapter.transcript.asked).toEqual([{ control: "model" }]);
		took(adapter, "boot:1");
		expect(adapter.transcript.session.model.current).toBe("opus");
		expect(adapter.transcript.asked).toEqual([]);
	});

	it("change the mode with set_permission_mode", () => {
		const adapter = inTurn();
		const [line] = configure(adapter, "mode", "plan");
		expect(JSON.parse(line!).request).toEqual({
			subtype: "set_permission_mode",
			mode: "plan",
		});
		expect(adapter.transcript.asked).toEqual([{ control: "mode" }]);
		took(adapter, "boot:1");
		expect(adapter.transcript.session.mode.current).toBe("plan");
		expect(adapter.transcript.asked).toEqual([]);
	});

	it("show a refusal as an error notice and leave the setting as it was", () => {
		const adapter = inTurn();
		configure(adapter, "model", "nonsense");
		adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "error",
					request_id: "boot:1",
					error: "Unknown model nonsense",
				},
			}),
		);
		expect(adapter.transcript.session.model.current).toBe("claude-sonnet-5");
		expect(adapter.transcript.asked).toEqual([]);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "error",
			text: NOTICE_WORDS.operationRefused("Claude", "").text,
			detail: "claude 2.1.0 refused set_model: Unknown model nonsense",
		});
	});

	it("change the effort with the /effort command, as a message, once the CLI has run it", () => {
		const adapter = inTurn();
		const [line] = configure(adapter, "effort", "high");
		expect(JSON.parse(line!).message).toEqual({
			role: "user",
			content: "/effort high",
		});
		// The turn running ends first: until its own end, it is asked for.
		expect(adapter.transcript.session.effort.current).toBeUndefined();
		expect(adapter.transcript.asked).toEqual([
			{ control: "effort", afterTurn: "high" },
		]);
		// Another one chosen meanwhile: the last is what it comes to.
		configure(adapter, "effort", "low");
		expect(adapter.transcript.asked).toEqual([
			{ control: "effort", afterTurn: "low" },
		]);
		adapter.received(result());
		expect(adapter.transcript.session.effort.current).toBeUndefined();
		expect(adapter.transcript.asked).toEqual([
			{ control: "effort", afterTurn: "low" },
		]);
		adapter.received(
			result({ num_turns: 0, local_command: "effort", result: "" }),
		);
		expect(adapter.transcript.session.effort.current).toBe("high");
		// The next in line now: no turn is in its way.
		expect(adapter.transcript.asked).toEqual([{ control: "effort" }]);
		adapter.received(
			result({ num_turns: 0, local_command: "effort", result: "" }),
		);
		expect(adapter.transcript.session.effort.current).toBe("low");
		expect(adapter.transcript.asked).toEqual([]);
	});

	it("asks for an effort with no turn running as a thing done at once", () => {
		const adapter = inTurn();
		adapter.received(result());
		configure(adapter, "effort", "high");
		expect(adapter.transcript.asked).toEqual([{ control: "effort" }]);
	});

	it("follow a mode change the CLI reports by itself", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "system",
				subtype: "status",
				status: null,
				permissionMode: "plan",
			}),
		);
		expect(adapter.transcript.session.mode.current).toBe("plan");
	});

	it("ignore a response to a request DevHub never made", () => {
		const adapter = inTurn();
		const before = adapter.transcript.entries.length;
		const step = adapter.received(controlAnswer("x:9"));
		expect(step.events).toEqual([]);
		expect(adapter.transcript.entries).toHaveLength(before);
		stillGoesOn(adapter);
	});
});

describe("the end of a turn", () => {
	it("records a failed turn with the CLI's own words, and the Agent reads as in error", () => {
		const adapter = inTurn();
		adapter.received(
			result({
				subtype: "error_during_execution",
				is_error: true,
				errors: ["API Error: 500", "gave up"],
			}),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "failed",
			detail: "API Error: 500\ngave up",
		});
		expect(conversationStatus(adapter.transcript)).toBe("error");
	});

	it("falls back to the result text as the detail of a failure with no errors listed", () => {
		const adapter = inTurn();
		adapter.received(
			result({ is_error: true, result: "Credit balance is too low" }),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			detail: "Credit balance is too low",
		});
	});

	it("shows an API error the assistant message stands for", () => {
		const adapter = inTurn();
		// Any error but the one that means "not signed in".
		adapter.received(
			assistantLine(
				"m",
				[{ type: "text", text: "API Error: Rate limit reached" }],
				null,
				{ error: "rate_limit" },
			),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "error",
			text: NOTICE_WORDS.apiRefused("").text,
			// What the API told the person is drawn as it came.
			quoted: "API Error: Rate limit reached",
			detail: expect.stringContaining("rate_limit"),
		});
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
	});
});

describe("a message whose pictures are too much for the API", () => {
	it("is refused in the person's sight, in the CLI's words, and the conversation goes on", () => {
		const adapter = inTurn();
		// Claude Code's own line for a 413, and the turn it ends.
		const words = "Request too large (max 32MB). Try with a smaller file.";
		adapter.received(
			assistantLine("m", [{ type: "text", text: words }], null, {
				error: "invalid_request",
			}),
		);
		adapter.received(result({ is_error: true, result: words }));
		expect(
			adapter.transcript.entries.find((entry) => entry.kind === "notice"),
		).toMatchObject({
			level: "error",
			text: NOTICE_WORDS.apiRefused("").text,
			quoted: words,
		});
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "turn-end",
			outcome: "failed",
			detail: words,
		});
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});
});

describe("a CLI that cannot work", () => {
	it("is not signed in when the API refuses it as unauthenticated: the conversation stops, saying what claude said and how to sign in", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine(
				"m",
				[{ type: "text", text: "Invalid API key · Please run /login" }],
				null,
				{ error: "authentication_failed" },
			),
		);
		// Its turn ends next, and the conversation stops with it.
		adapter.received(
			result({
				is_error: true,
				result: "Invalid API key · Please run /login",
			}),
		);
		expect(adapter.transcript.state).toEqual({
			phase: "broken",
			failure: {
				code: "not_signed_in",
				detail:
					"claude 2.1.0 の応答: “Invalid API key · Please run /login”。このエージェントのマシンのターミナルで `claude auth login` (claude の中なら `/login`) を実行してサインインし、もう一度試してください。",
			},
		});
		// What the CLI said is still in the transcript, in its own words.
		expect(
			adapter.transcript.entries.find((entry) => entry.kind === "assistant"),
		).toMatchObject({
			blocks: [
				{ kind: "text", markdown: "Invalid API key · Please run /login" },
			],
		});
	});

	it("is not signed in when another API error says, in its words, that the OAuth token expired or was revoked", () => {
		for (const words of [
			'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}} · Please run /login',
			"OAuth token revoked · Please run /login",
		]) {
			const adapter = inTurn();
			adapter.received(
				assistantLine("m", [{ type: "text", text: words }], null, {
					error: "unknown",
				}),
			);
			adapter.received(result({ is_error: true, result: words }));
			expect(adapter.transcript.state).toMatchObject({
				phase: "broken",
				failure: {
					code: "not_signed_in",
					detail: expect.stringContaining("claude auth login") as string,
				},
			});
		}
	});

	it("leaves an API error that says nothing of a sign-in a notice on a running turn", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine(
				"m",
				[{ type: "text", text: "API Error: 529 Overloaded" }],
				null,
				{ error: "server_error" },
			),
		);
		expect(adapter.transcript.state.phase).toBe("ready");
	});

	it("goes on after a restart once signed out: the new CLI's start lifts the stop and is greeted afresh", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine(
				"m",
				[{ type: "text", text: "OAuth token has expired" }],
				null,
				{ error: "authentication_failed" },
			),
		);
		adapter.received(
			result({ is_error: true, result: "OAuth token has expired" }),
		);
		expect(adapter.transcript.state.phase).toBe("broken");
		expect(adapter.restart()).toEqual({
			kind: "restart",
			session: ["--resume", SESSION],
			mark: [RESTART_MARK],
		});
		const step = adapter.received(RESTART_MARK);
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		expect(step.replies.map((line) => JSON.parse(line))).toMatchObject([
			{ type: "control_request", request: { subtype: "initialize" } },
		]);
		for (const line of step.replies) adapter.sent(line);
		const initialize = JSON.parse(step.replies[0]!) as { request_id: string };
		adapter.received(
			controlAnswer(initialize.request_id, { commands: [], models: [] }),
		);
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
	});

	it("refused the conversation when it refuses the handshake", () => {
		const adapter = new ClaudeAdapter("boot");
		for (const line of adapter.opening()) adapter.sent(line);
		adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "error",
					request_id: "boot:1",
					error: "unsupported protocol",
				},
			}),
		);
		expect(adapter.transcript.state).toEqual({
			phase: "broken",
			failure: {
				code: "refused",
				detail: "claude refused the handshake: unsupported protocol",
			},
		});
	});
});

describe("system events", () => {
	it("show an API retry as a warning", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "system",
				subtype: "api_retry",
				attempt: 2,
				max_retries: 10,
				retry_delay_ms: 4000,
				error_status: 529,
			}),
		);
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "warning",
			detail: expect.stringContaining(
				"The API request failed (529); retrying in 4s (attempt 2 of 10)",
			),
		});
	});

	it("show a background task's end on the call that started it, not as a notice", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_bg", "Bash", {
					command: "npm test",
					run_in_background: true,
				}),
			]),
		);
		adapter.received(
			json({
				type: "system",
				subtype: "task_notification",
				tool_use_id: "toolu_bg",
				status: "completed",
				summary: "npm test finished",
			}),
		);
		expect(entry(adapter, "tool:toolu_bg")).toMatchObject({
			background: { state: "succeeded", summary: "npm test finished" },
		});
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toEqual([]);
	});

	it("mark a failed subagent failed", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_t", "Agent", {
					description: "d",
					prompt: "p",
					subagent_type: "general",
				}),
			]),
		);
		adapter.received(
			json({
				type: "system",
				subtype: "task_notification",
				tool_use_id: "toolu_t",
				status: "failed",
				summary: "crashed",
			}),
		);
		expect((entry(adapter, "tool:toolu_t") as ToolEntry).spawns?.state).toBe(
			"failed",
		);
	});
});

/**
 * A real session, scrubbed (see the capture's header): what the CLI printed
 * and what DevHub wrote, in the order they happened. Where it and the
 * hand-written fixtures disagree, the capture is right.
 */
describe("the captured session", () => {
	const lines = fixture("claude-session.capture.ndjson");

	function played(upTo = lines.length): ClaudeAdapter {
		const adapter = new ClaudeAdapter("replay");
		play(adapter, lines.slice(0, upTo));
		return adapter;
	}

	it("plays through to an idle conversation, with every turn completed and nothing it does not know", () => {
		const { transcript } = played();
		expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(
			transcript.entries
				.filter((entry) => entry.kind === "turn-end")
				.map((entry) => (entry.kind === "turn-end" ? entry.outcome : "")),
		).toEqual([
			"completed",
			"completed",
			"completed",
			"completed",
			"completed",
		]);
		expect(
			transcript.entries.flatMap((entry) =>
				entry.kind === "notice" ? [entry.text] : [],
			),
			// It was captured from a CLI started with its own schedules on.
		).toEqual([NOTICE_WORDS.ownSchedulesOn("Claude").text]);
		expect(
			transcript.entries
				.filter((entry) => entry.kind === "user")
				.map((entry) => entry.kind === "user" && entry.origin),
		).toEqual(["person", "person", "person", "person"]);
	});

	it("draws no thinking the API withheld: no empty block, and no message made of nothing else", () => {
		const { transcript } = played();
		for (const entry of transcript.entries) {
			if (entry.kind !== "assistant") continue;
			expect(entry.blocks.length).toBeGreaterThan(0);
			for (const block of entry.blocks) {
				if (block.kind === "thinking") expect(block.text).not.toBe("");
			}
		}
	});

	it("hangs a background subagent's work under the Agent call, and asks for its Bash call after the turn is over", () => {
		const adapter = new ClaudeAdapter("replay");
		const asked = lines.findIndex((each) =>
			each.line.includes('"subtype":"can_use_tool"'),
		);
		play(adapter, lines.slice(0, asked + 1));
		const agent = adapter.transcript.entries.find(
			(entry) => entry.kind === "tool" && entry.tool === "Agent",
		) as ToolEntry;
		expect(agent.spawns).toMatchObject({
			label: "general-purpose",
			state: "running",
		});
		const [request] = adapter.transcript.requests;
		const bash = adapter.transcript.entries.find(
			(entry) => entry.id === request?.entry,
		) as ToolEntry;
		expect(bash).toMatchObject({
			tool: "Bash",
			parent: agent.id,
			status: "running",
		});
		expect(request?.choices.map((choice) => choice.id)).toContain("allow");
		// The turn that started it has already ended; the request is still owed an answer.
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(conversationStatus(adapter.transcript)).toBe("waiting");

		play(adapter, lines.slice(asked + 1));
		const { transcript } = adapter;
		expect(transcript.requests).toEqual([]);
		expect(
			transcript.entries.find((entry) => entry.id === bash.id),
		).toMatchObject({ status: "succeeded" });
		expect(
			(transcript.entries.find((entry) => entry.id === agent.id) as ToolEntry)
				.spawns?.state,
		).toBe("succeeded");
	});

	it("reads a turn the CLI starts by itself, when a background subagent finishes, as running", () => {
		const own = lines.findLastIndex(
			(each) =>
				each.line.includes('"type":"message_start"') &&
				each.line.includes('"parent_tool_use_id":null'),
		);
		const adapter = new ClaudeAdapter("replay");
		play(adapter, lines.slice(0, own + 1));
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
	});

	it("draws the Markdown and runs the Bash call to its output", () => {
		const { transcript } = played();
		const texts = transcript.entries.flatMap((entry) =>
			entry.kind === "assistant"
				? entry.blocks.flatMap((block) =>
						block.kind === "text" ? [block.markdown] : [],
					)
				: [],
		);
		expect(texts[0]).toContain("| Key | Value |");
		expect(texts[0]).toContain("```typescript");
		expect(
			transcript.entries.find((entry) => entry.kind === "tool"),
		).toMatchObject({
			tool: "Bash",
			title: { verb: "Bash", target: "pwd" },
			status: "succeeded",
			// The captured result carries Bash's own account (stdout apart).
			output: [
				{
					kind: "command",
					exitCode: undefined,
					output: "/home/testuser/project",
					stderr: undefined,
					interrupted: false,
				},
			],
		});
	});

	it("knows the mode from the handshake, before the first turn names it", () => {
		const { transcript } = played(2);
		expect(transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(transcript.session.mode.current).toBe("default");
	});

	it("names the model by the choice the CLI resolved it from, and offers the effort that model has", () => {
		const firstTurn = lines.findIndex((each) =>
			each.line.includes('"subtype":"init"'),
		);
		const { session } = played(firstTurn + 1).transcript;
		expect(session.agentVersion).toBe("2.1.281");
		expect(session.cwd).toBe("/home/testuser/project");
		// Haiku, reported by its full name, is the "haiku" choice — and has no effort to choose.
		expect(session.model.current).toBe("haiku");
		expect(session.effort).toEqual({ current: undefined, choices: [] });
	});

	it("offers every effort level a model supports, as the handshake lists them", () => {
		const adapter = played(2);
		adapter.received(init({ model: "claude-sonnet-5" }));
		const { session } = adapter.transcript;
		expect(session.model.current).toBe("sonnet");
		expect(session.effort.choices.map((choice) => choice.id)).toEqual([
			"low",
			"medium",
			"high",
			"xhigh",
			"max",
		]);
	});
});

describe("a usage limit", () => {
	it("keeps each window's length, decided from its key, a per-model week named apart from the account's, and none for a key of no documented length", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "rate_limit_event",
				rate_limit_info: {
					status: "allowed",
					unifiedWindows: {
						some_new_window: { utilization: 0.4, resetsAt: 1_800_000_300 },
						seven_day_overage_included: {
							utilization: 0.3,
							resetsAt: 1_800_000_200,
						},
						seven_day: { utilization: 0.2, resetsAt: 1_800_000_100 },
						five_hour: { utilization: 0.1, resetsAt: 1_800_000_000 },
					},
				},
				session_id: SESSION,
			}),
		);
		// In the table's order, whatever the event's: the account's first.
		expect(
			adapter.transcript.usage?.rateLimits?.map(
				({ window, of, durationMinutes }) => ({ window, of, durationMinutes }),
			),
		).toEqual([
			{ window: "5-hour", durationMinutes: 300 },
			{ window: "7-day", durationMinutes: 10_080 },
			{
				window: "7-day overage-included",
				of: "overage-included",
				durationMinutes: 10_080,
			},
			{ window: "some new window", of: "some new window" },
		]);
	});

	it("reads a plan without a five-hour limit (Ultra): the windows it has, none required", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "rate_limit_event",
				rate_limit_info: {
					status: "allowed",
					rateLimitType: "seven_day",
					utilization: 0.2,
					resetsAt: 1_800_000_100,
					unifiedWindows: {
						seven_day: { utilization: 0.2, resetsAt: 1_800_000_100 },
						seven_day_overage_included: {
							utilization: 0.5,
							resetsAt: 1_800_000_200,
						},
					},
				},
				session_id: SESSION,
			}),
		);
		expect(adapter.transcript.usage?.rateLimits).toEqual([
			{
				window: "7-day",
				durationMinutes: 10_080,
				usedPercent: 20,
				resetsAt: 1_800_000_100_000,
			},
			{
				window: "7-day overage-included",
				of: "overage-included",
				durationMinutes: 10_080,
				usedPercent: 50,
				resetsAt: 1_800_000_200_000,
			},
		]);
	});

	it("names a per-model week the event's rateLimitType alone reports by its model", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "rate_limit_event",
				rate_limit_info: {
					status: "allowed_warning",
					rateLimitType: "seven_day_opus",
					utilization: 0.9,
					resetsAt: 1_800_000_000,
				},
				session_id: SESSION,
			}),
		);
		expect(
			adapter.transcript.usage?.rateLimits?.map(
				({ window, of, durationMinutes }) => ({ window, of, durationMinutes }),
			),
		).toEqual([{ window: "7-day Opus", of: "Opus", durationMinutes: 10_080 }]);
	});

	it("is said, and the conversation still takes the person's next message", () => {
		const adapter = inTurn();
		// The limit's event names no window when the CLI cannot tell which
		// one limits (`rateLimitType` is optional in its schema).
		adapter.received(
			json({
				type: "rate_limit_event",
				rate_limit_info: {
					status: "rejected",
					resetsAt: 1_800_000_000,
					isUsingOverage: false,
				},
				session_id: SESSION,
			}),
		);
		adapter.received(
			assistantLine(
				"m",
				[{ type: "text", text: "You've hit your limit · resets 3am" }],
				null,
				{ error: "rate_limit" },
			),
		);
		adapter.received(
			result({ is_error: true, result: "You've hit your limit" }),
		);
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(
			adapter.transcript.entries.some(
				(each) =>
					each.kind === "notice" && noticeAccount(each).includes("rate_limit"),
			),
		).toBe(true);
		expect(
			perform(adapter, {
				kind: "send",
				text: "again",
				images: [],
				origin: "person",
			}),
		).toHaveLength(1);
	});
});

describe("a turn a usage limit stopped", () => {
	const RESETS = 1_800_000_000;
	const rejected = (fields: Record<string, unknown> = {}) =>
		json({
			type: "rate_limit_event",
			rate_limit_info: {
				status: "rejected",
				resetsAt: RESETS,
				rateLimitType: "five_hour",
				...fields,
			},
			session_id: SESSION,
		});
	const limitAnswer = assistantLine(
		"m",
		[{ type: "text", text: "You've hit your limit · resets 3am" }],
		null,
		{ error: "rate_limit" },
	);
	const creditAnswer = assistantLine(
		"m",
		[{ type: "text", text: "Credit balance is too low" }],
		null,
		{ error: "billing_error" },
	);
	const lastEnd = (adapter: ClaudeAdapter) =>
		adapter.transcript.entries.findLast((each) => each.kind === "turn-end");

	it("ends with the limit and the reset of the window that stopped it", () => {
		const adapter = inTurn();
		adapter.received(rejected());
		adapter.received(limitAnswer);
		adapter.received(
			result({ is_error: true, result: "You've hit your limit" }),
		);
		expect(lastEnd(adapter)).toMatchObject({
			outcome: "failed",
			stopped: { kind: "limit", resetsAt: RESETS * 1000 },
		});
	});

	it("is a limit on the model's limit answer alone, whose reset only the windows say", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "rate_limit_event",
				rate_limit_info: {
					status: "allowed_warning",
					unifiedWindows: {
						five_hour: { utilization: 1, resetsAt: RESETS },
						seven_day: { utilization: 0.4, resetsAt: RESETS + 99 },
					},
				},
				session_id: SESSION,
			}),
		);
		adapter.received(limitAnswer);
		adapter.received(
			result({ is_error: true, result: "You've hit your limit" }),
		);
		expect(lastEnd(adapter)?.stopped).toEqual({
			kind: "limit",
			resetsAt: undefined,
		});
	});

	it("learns its reset from a refusal the CLI reports after the turn ended", () => {
		const adapter = inTurn();
		adapter.received(limitAnswer);
		adapter.received(
			result({ is_error: true, result: "You've hit your limit" }),
		);
		expect(lastEnd(adapter)).toMatchObject({
			stopped: { kind: "limit", resetsAt: undefined },
		});
		adapter.received(rejected());
		expect(lastEnd(adapter)).toMatchObject({
			stopped: { kind: "limit", resetsAt: RESETS * 1000 },
		});
	});

	it("is no limit of the plan's while its CLI runs on an API key, whose own limit it is", () => {
		const onKey = (apiKeySource: string) => {
			const adapter = inTurn();
			adapter.received(init({ apiKeySource }));
			adapter.received(limitAnswer);
			adapter.received(result({ is_error: true, result: "rate limited" }));
			return lastEnd(adapter);
		};
		expect(onKey("ANTHROPIC_API_KEY")).toMatchObject({
			outcome: "failed",
			stopped: undefined,
		});
		for (const plan of ["none", "oauth"])
			expect(onKey(plan)?.stopped).toMatchObject({ kind: "limit" });
	});

	it("is a turn refused for want of credit, which no reset ends, until the next", () => {
		const adapter = inTurn();
		adapter.received(rejected());
		adapter.received(creditAnswer);
		adapter.received(
			result({ is_error: true, result: "Credit balance is too low" }),
		);
		expect(lastEnd(adapter)?.stopped).toEqual({ kind: "credit" });
		perform(adapter, aSend("more"));
		adapter.received(echo("more", "u-more"));
		adapter.received(result({ is_error: true, result: "Something broke" }));
		expect(lastEnd(adapter)?.stopped).toBeUndefined();
	});

	it("is not a turn that failed otherwise, nor one the person stopped", () => {
		const failed = inTurn();
		failed.received(result({ is_error: true, result: "Something broke" }));
		expect(lastEnd(failed)).toMatchObject({ stopped: undefined });

		const stopped = inTurn();
		stopped.received(rejected());
		perform(stopped, { kind: "interrupt" });
		stopped.received(result({ is_error: true, result: "interrupted" }));
		expect(lastEnd(stopped)).toMatchObject({
			outcome: "interrupted",
			stopped: undefined,
		});
	});

	it("is not a refusal the turn got past: the model answered again, on Extra usage say", () => {
		const adapter = inTurn();
		adapter.received(rejected({ isUsingOverage: true }));
		adapter.received(
			assistantLine("m2", [{ type: "text", text: "going on" }], null),
		);
		adapter.received(result({ is_error: true, result: "Overloaded" }));
		expect(lastEnd(adapter)).toMatchObject({
			outcome: "failed",
			stopped: undefined,
		});
	});

	it("is not a subagent's refusal: the turn it was started from goes on", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m2", [
				{ type: "tool_use", id: "toolu_sub", name: "Agent", input: {} },
			]),
		);
		for (const error of ["billing_error", "rate_limit"])
			adapter.received(
				assistantLine(
					`sub-${error}`,
					[{ type: "text", text: "Credit balance is too low" }],
					"toolu_sub",
					{ error },
				),
			);
		adapter.received(result({ is_error: true, result: "Something broke" }));
		expect(lastEnd(adapter)).toMatchObject({ stopped: undefined });
	});

	it("is not carried into the next turn", () => {
		const adapter = inTurn();
		adapter.received(rejected());
		adapter.received(result());
		perform(adapter, aSend("more"));
		adapter.received(echo("more", "u-more"));
		adapter.received(result({ is_error: true, result: "Something broke" }));
		expect(lastEnd(adapter)).toMatchObject({ stopped: undefined });
	});

	it("is gone on with by a message sent for the person, which says so, live and replayed", () => {
		const adapter = inTurn();
		adapter.received(rejected());
		adapter.received(limitAnswer);
		adapter.received(
			result({ is_error: true, result: "You've hit your limit" }),
		);
		const written = perform(
			adapter,
			aSend("続けて", { origin: "after-limit" }),
		);
		expect(adapter.transcript.sending).toMatchObject([
			{ text: "続けて", origin: "after-limit" },
		]);
		const replayed = new ClaudeAdapter("replay");
		replayed.received(init());
		for (const line of written) replayed.sent(line);
		expect(replayed.transcript.sending).toMatchObject([
			{ text: "続けて", origin: "after-limit" },
		]);
		adapter.received(echo("続けて", "u-resume"));
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "user",
			text: "続けて",
			origin: "after-limit",
		});
	});
});

describe("going on with another session (/resume)", () => {
	const OTHER = sessionId("00000000-0000-4000-8000-0000000000a1");
	function oneTurn(): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, aSend("first"));
		adapter.received(echo("first", "u1"));
		adapter.received(
			assistantLine("msg_1", [{ type: "text", text: "one" }], null, {
				uuid: "a1",
			}),
		);
		adapter.received(result());
		return adapter;
	}
	const history = claudeHistoryLines(
		OTHER,
		readFileSync(
			join(FIXTURES, "claude-session-file.handwritten.jsonl"),
			"utf8",
		),
	);

	it("starts the CLI again on the other session, with its past in the mark after the switch", () => {
		const adapter = oneTurn();
		const plan = adapter.resumeSession(OTHER, history);
		expect(plan).toEqual({
			kind: "restart",
			session: ["--resume", OTHER],
			mark: [resumeMark(OTHER), ...history],
		});
		// Nothing changes until the host puts the mark in the journal.
		expect(entry(adapter, "user:u1")).toMatchObject({ text: "first" });
		if (plan.kind !== "restart") throw new Error("not a restart");

		const [switched, ...past] = plan.mark;
		const step = adapter.received(switched!);
		expect(step.events).toContainEqual({
			type: "session-switched",
			session: OTHER,
		});
		expect(adapter.transcript.entries).toEqual([]);
		expect(adapter.transcript.session.sessionId).toBe(OTHER);
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "rewinding",
		});
		expect(step.replies.map((line) => JSON.parse(line))).toEqual([
			{
				type: "control_request",
				request_id: expect.stringMatching(/^boot:\d+$/u),
				request: { subtype: "initialize" },
			},
		]);
		for (const line of past) adapter.received(line);
		expect(entry(adapter, "user:u2")).toMatchObject({
			text: "List the files in src",
		});
		for (const line of step.replies) adapter.sent(line);
		adapter.received(
			controlAnswer(JSON.parse(step.replies[0]!).request_id, {
				commands: [],
				models: [],
			}),
		);
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
		// The other session's past is where an edit cuts now.
		expect(
			adapter.transcript.entries.some((each) => each.id === "user:u1"),
		).toBe(false);
	});

	it("offers /resume as DevHub's own picker, listed or not", () => {
		expect(
			oneTurn().transcript.session.commands.find(
				(command) => command.name === "resume",
			),
		).toMatchObject({ route: "resume" });
	});

	it("is refused while a turn runs", () => {
		const adapter = new ClaudeAdapter("boot");
		adapter.received(init());
		perform(adapter, aSend("first"));
		adapter.received(echo("first", "u1"));
		expect(() => adapter.resumeSession(OTHER, [])).toThrow(/not idle/);
	});
});

describe("restarting the session", () => {
	it("starts the CLI again on the session it is on, with the restart mark between the two", () => {
		const adapter = inTurn();
		expect(adapter.restart()).toEqual({
			kind: "restart",
			session: ["--resume", SESSION],
			mark: [RESTART_MARK],
		});
		// Nothing changes until the host puts the mark in the journal.
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
	});

	it("shows the mode the new CLI says it is on, not one chosen of the CLI before it", () => {
		const adapter = inTurn();
		adapter.received(
			json({
				type: "system",
				subtype: "status",
				status: null,
				permissionMode: "plan",
			}),
		);
		expect(adapter.transcript.session.mode.current).toBe("plan");
		const step = adapter.received(RESTART_MARK);
		for (const line of step.replies) adapter.sent(line);
		const initialize = step.replies
			.map((line) => JSON.parse(line) as { request_id: string })
			.at(-1)!;
		adapter.received(
			controlAnswer(initialize.request_id, {
				commands: [],
				models: [],
				current_permission_mode: "auto",
			}),
		);
		expect(adapter.transcript.session.mode.current).toBe("auto");
	});

	it("starts a CLI that has named no session yet on a new one", () => {
		expect(new ClaudeAdapter("boot").restart()).toEqual({
			kind: "restart",
			session: [],
			mark: [RESTART_MARK],
		});
	});

	it("keeps the conversation, stops what the CLI had going greets the new CLI, and says it once that is ready", () => {
		const adapter = askingForBash();
		const step = adapter.received(RESTART_MARK);
		expect(step.events).toContainEqual({ type: "restarted" });
		const { transcript } = adapter;
		expect(entry(adapter, "user:u-go")).toMatchObject({ text: "go" });
		expect((entry(adapter, "tool:toolu_1") as ToolEntry).status).toBe(
			"interrupted",
		);
		expect(transcript.requests).toEqual([]);
		// It is not said to be started again before it is.
		expect(transcript.entries.at(-1)).toMatchObject({ kind: "tool" });
		expect(transcript.session.sessionId).toBe(SESSION);
		expect(transcript.state).toEqual({ phase: "ready", turn: "rewinding" });
		expect(step.replies.map((line) => JSON.parse(line))).toEqual([
			{
				type: "control_request",
				request_id: "boot:1",
				request: { subtype: "initialize" },
			},
		]);
		for (const line of step.replies) adapter.sent(line);
		adapter.received(controlAnswer("boot:1", { commands: [], models: [] }));
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(adapter.transcript.entries.at(-1)).toMatchObject({
			kind: "notice",
			level: "info",
			text: NOTICE_WORDS.restarted().text,
		});
		// The new CLI offers the commands again, DevHub's own with them.
		expect(
			adapter.transcript.session.commands.find(
				(command) => command.name === "restart",
			),
		).toMatchObject({ trigger: "/", route: "restart" });
	});
});
