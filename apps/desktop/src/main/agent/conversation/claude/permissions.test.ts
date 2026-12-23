/** What Claude asks the person, and how each answer is written back. */

import { describe, expect, it } from "vitest";
import {
	askingForBash,
	assistantLine,
	canUseTool,
	entry,
	fixture,
	inTurn,
	json,
	perform,
	play,
	SESSION,
	skippedLines,
	stillGoesOn,
	toolResult,
	toolUse,
} from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { UNANSWERED } from "./toolCalls.js";
import { NOTICE_WORDS } from "../../../../model/noticeWords.js";
import { conversationStatus } from "../../../../model/conversationReadings.js";
import {
	entryId,
	requestId,
	type PendingRequest,
	type Question,
	type RequestAnswer,
	type ToolEntry,
} from "../../../../model/conversation.js";

describe("a plan put before the person", () => {
	it("is gone on with or sent back, not allowed once", () => {
		const adapter = inTurn();
		adapter.received(
			canUseTool("plan", {
				tool_name: "ExitPlanMode",
				input: { plan: "# Plan" },
				tool_use_id: "toolu_1",
				permission_suggestions: [],
			}),
		);
		expect(
			adapter.transcript.requests[0]?.choices.map(({ id, label }) => [
				id,
				label,
			]),
		).toEqual([
			["allow", "この計画で進める"],
			["deny", "計画を直してもらう"],
		]);
	});
});

describe("the permission fixture", () => {
	const lines = fixture("claude-permission-turn.ndjson");

	function played(): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot-a");
		play(adapter, lines);
		return adapter;
	}

	it("ends in one idle transcript: the message, the thinking and text, the tool, the answer, the turn", () => {
		const adapter = played();
		expect(adapter.transcript.entries).toEqual([
			{
				kind: "user",
				id: "user:00000000-0000-4000-8000-0000000000a1",
				parent: null,
				text: "Run pwd with Bash",
				images: [],
				origin: "person",
				rewindable: true,
				send: "sent:1",
			},
			{
				kind: "assistant",
				id: "assistant:msg_01:0",
				parent: null,
				blocks: [
					{ kind: "thinking", text: "The user wants pwd." },
					{ kind: "text", markdown: "I'll run `pwd`." },
				],
				streaming: false,
			},
			{
				kind: "tool",
				id: "tool:toolu_01",
				parent: null,
				tool: "Bash",
				title: "Bash: pwd",
				input: { command: "pwd", description: "Print the working directory" },
				target: { text: "pwd", as: "command" },
				status: "succeeded",
				output: [{ kind: "text", text: "/home/testuser/project" }],
				spawns: undefined,
				outsideSandbox: false,
			},
			{
				kind: "assistant",
				id: "assistant:msg_02:0",
				parent: null,
				blocks: [
					{ kind: "text", markdown: "You are in `/home/testuser/project`." },
				],
				streaming: false,
			},
			{
				kind: "turn-end",
				id: "turn:1",
				outcome: "completed",
				detail: undefined,
				usage: {
					inputTokens: 1500,
					outputTokens: 80,
					cachedInputTokens: 1200,
					contextTokens: undefined,
					contextWindow: undefined,
					costUsd: 0.0123,
					rateLimits: [
						{
							window: "5-hour",
							durationMinutes: 300,
							usedPercent: 25,
							resetsAt: 1_800_000_000_000,
						},
					],
				},
				durationMs: 4210,
				answers: ["sent:1"],
			},
		]);
		expect(adapter.transcript.requests).toEqual([]);
		expect(adapter.transcript.state).toEqual({ phase: "ready", turn: "none" });
		expect(conversationStatus(adapter.transcript)).toBe("idle");
	});

	it("carries the commands and models the initialize response listed, without the sign-in ones", () => {
		const { session } = played().transcript;
		expect(session.commands).toEqual([
			{
				trigger: "/",
				name: "review",
				description: "Review a pull request",
				argumentHint: "<pr>",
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
				name: "compact",
				description: "Compact the conversation",
				argumentHint: "[instructions]",
				route: "message",
				firstOnly: true,
			},
			{
				trigger: "/",
				name: "init",
				description: "",
				argumentHint: undefined,
				route: "message",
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
		// This handshake names no `resolvedModel`, so no choice is known to be
		// the session's model: it is a choice of its own.
		expect(session.model).toEqual({
			current: "claude-sonnet-5",
			choices: [
				{
					id: "claude-sonnet-5",
					label: "claude-sonnet-5",
				},
				{ id: "default", label: "default", detail: "Default" },
				{ id: "sonnet", label: "sonnet", detail: "Sonnet" },
			],
		});
	});

	it("keeps the usage of the conversation: cost, tokens and the rate limit", () => {
		expect(played().transcript.usage).toEqual({
			inputTokens: 1500,
			outputTokens: 80,
			cachedInputTokens: 1200,
			contextTokens: undefined,
			contextWindow: undefined,
			costUsd: 0.0123,
			rateLimits: [
				{
					window: "5-hour",
					durationMinutes: 300,
					usedPercent: 25,
					resetsAt: 1_800_000_000_000,
				},
			],
		});
	});

	it("streams the assistant message block by block before it is final", () => {
		const adapter = new ClaudeAdapter("boot-a");
		const upToSecondDelta = lines.findIndex((each) =>
			each.line.includes('`pwd`."}}'),
		);
		play(adapter, lines.slice(0, upToSecondDelta + 1));
		expect(entry(adapter, "assistant:msg_01:0")).toEqual({
			kind: "assistant",
			id: "assistant:msg_01:0",
			parent: null,
			blocks: [
				{ kind: "thinking", text: "The user wants pwd." },
				{ kind: "text", markdown: "I'll run `pwd`." },
			],
			streaming: true,
		});
		expect(adapter.transcript.state).toEqual({
			phase: "ready",
			turn: "running",
		});
		expect(conversationStatus(adapter.transcript)).toBe("working");
	});

	it("sends the text of a delta as a delta, not as the whole message again", () => {
		const adapter = new ClaudeAdapter("boot-a");
		const events = play(adapter, lines);
		expect(events).toContainEqual({
			type: "text-delta",
			entry: entryId("assistant:msg_01:0"),
			block: 1,
			text: "I'll run ",
		});
	});

	it("shows the tool running from the moment its block starts", () => {
		const adapter = new ClaudeAdapter("boot-a");
		const toolStart = lines.findIndex((each) =>
			each.line.includes('"content_block_start","index":2'),
		);
		play(adapter, lines.slice(0, toolStart + 1));
		expect(entry(adapter, "tool:toolu_01")).toMatchObject({
			status: "running",
			title: "Bash",
			input: {},
		});
	});

	it("waits on the permission request, about the tool it names, until DevHub answers", () => {
		const adapter = new ClaudeAdapter("boot-a");
		const asked = lines.findIndex((each) => each.line.includes("can_use_tool"));
		play(adapter, lines.slice(0, asked + 1));
		expect(adapter.transcript.requests).toEqual([
			{
				id: requestId("perm-1"),
				entry: entryId("tool:toolu_01"),
				subject: {
					kind: "command",
					command: "pwd",
					cwd: undefined,
					heading: "Print the working directory",
					notes: [],
					reason: undefined,
				},
				choices: [
					{
						id: "allow",
						label: "今回だけ許可",
						tone: "allow",
						takesText: false,
					},
					{
						id: "suggestion:0",
						label: "Bash(pwd) をいつも許可",
						tone: "allow",
						takesText: false,
					},
					{ id: "deny", label: "拒否", tone: "deny", takesText: true },
				],
			},
		]);
		expect(conversationStatus(adapter.transcript)).toBe("waiting");

		const answer = adapter.encode({
			kind: "answer",
			request: requestId("perm-1"),
			answer: { kind: "choice", choiceId: "allow", text: undefined },
		});
		expect(answer).toEqual([lines[asked + 1]!.line]);
		expect(adapter.transcript.requests).toHaveLength(1);
		adapter.sent(answer[0]!);
		expect(adapter.transcript.requests).toEqual([]);
	});

	it("writes the user message the fixture recorded", () => {
		const adapter = new ClaudeAdapter("boot-a");
		const [line] = adapter.encode({
			kind: "send",
			images: [],
			text: "Run pwd with Bash",
			origin: "person",
		});
		const recorded = lines.find(
			(each) => each.side === "sent" && each.line.includes('"type":"user"'),
		);
		expect(JSON.parse(line!)).toEqual({
			...JSON.parse(recorded!.line),
			uuid: expect.any(String),
		});
	});

	it("folds to the same transcript whether replayed or followed live", () => {
		const live = new ClaudeAdapter("boot-a");
		const liveEvents = play(live, lines);
		const replayed = new ClaudeAdapter("boot-b");
		play(replayed, lines);
		expect(replayed.transcript).toEqual(live.transcript);
		expect(liveEvents.length).toBeGreaterThan(0);
	});
});

describe("permission requests", () => {
	it("offer allowing once, each suggestion, and denying with a reason", () => {
		const adapter = askingForBash();
		const [request] = adapter.transcript.requests;
		expect(request!.subject).toMatchObject({
			kind: "command",
			reason: "rm is not in the allow list",
		});
		expect(request!.choices.map((each) => each.label)).toEqual([
			"今回だけ許可",
			"Bash(rm -rf build) をいつも許可",
			"モードを「編集を承認」に切り替える",
			"拒否",
		]);
	});

	it("carry a chosen suggestion back as the permission update", () => {
		const adapter = askingForBash();
		const [line] = adapter.encode({
			kind: "answer",
			request: requestId("perm"),
			answer: { kind: "choice", choiceId: "suggestion:0", text: undefined },
		});
		expect(JSON.parse(line!)).toEqual({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: "perm",
				response: {
					behavior: "allow",
					updatedInput: { command: "rm -rf build" },
					updatedPermissions: [
						{
							type: "addRules",
							rules: [{ toolName: "Bash", ruleContent: "rm -rf build" }],
							behavior: "allow",
							destination: "localSettings",
						},
					],
				},
			},
		});
	});

	it("deny with the person's words, and the tool call ends denied", () => {
		const adapter = askingForBash();
		const [line] = perform(adapter, {
			kind: "answer",
			request: requestId("perm"),
			answer: { kind: "choice", choiceId: "deny", text: "use make clean" },
		});
		expect(JSON.parse(line!).response.response).toEqual({
			behavior: "deny",
			message: "use make clean",
		});
		expect(adapter.transcript.requests).toEqual([]);
		adapter.received(toolResult("toolu_1", "use make clean", true));
		expect(entry(adapter, "tool:toolu_1")).toMatchObject({
			status: "denied",
			// Said on the call's line, not in its fold alone.
			denial: { summary: "拒否の理由: use make clean", detail: undefined },
		});
	});

	it("deny without words, which the call's 拒否 says alone; many lines are folded under their first", () => {
		for (const [text, denial] of [
			[undefined, undefined],
			[
				"use make clean\nand say why",
				{
					summary: "拒否の理由: use make clean",
					detail: "use make clean\nand say why",
				},
			],
		] as const) {
			const adapter = askingForBash();
			perform(adapter, {
				kind: "answer",
				request: requestId("perm"),
				answer: { kind: "choice", choiceId: "deny", text },
			});
			expect((entry(adapter, "tool:toolu_1") as ToolEntry).denial).toEqual(
				denial,
			);
		}
	});

	it("deny with a stock sentence when the person gave none", () => {
		const adapter = askingForBash();
		const [line] = adapter.encode({
			kind: "answer",
			request: requestId("perm"),
			answer: { kind: "choice", choiceId: "deny", text: undefined },
		});
		expect(JSON.parse(line!).response.response.message).toMatch(
			/拒否されました/u,
		);
	});

	it("never deny with an empty message, which the API refuses for the rest of the session", () => {
		// claude 2.1.328 turns the deny's `message` into an `is_error`
		// tool_result's content; an empty one fails every later request with
		// 400 "tool_result: content cannot be empty if `is_error` is true".
		for (const text of ["", "   "]) {
			const adapter = askingForBash();
			const [line] = adapter.encode({
				kind: "answer",
				request: requestId("perm"),
				answer: { kind: "choice", choiceId: "deny", text },
			});
			expect(JSON.parse(line!)).toEqual({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: "perm",
					response: {
						behavior: "deny",
						message: "DevHub で拒否されました。",
					},
				},
			});
		}
	});

	it("close when the CLI cancels them", () => {
		const adapter = askingForBash();
		adapter.received(
			json({ type: "control_cancel_request", request_id: "perm" }),
		);
		expect(adapter.transcript.requests).toEqual([]);
	});

	it("ignore a cancel for a request already answered", () => {
		const adapter = askingForBash();
		perform(adapter, {
			kind: "answer",
			request: requestId("perm"),
			answer: { kind: "choice", choiceId: "allow", text: undefined },
		});
		expect(
			adapter.received(
				json({ type: "control_cancel_request", request_id: "perm" }),
			).events,
		).toEqual([]);
	});

	it("refuse an answer to a request that is not pending, or with a choice it did not offer", () => {
		const adapter = askingForBash();
		expect(() =>
			adapter.encode({
				kind: "answer",
				request: requestId("nope"),
				answer: { kind: "choice", choiceId: "allow", text: undefined },
			}),
		).toThrow(/is not open/);
		expect(() =>
			adapter.encode({
				kind: "answer",
				request: requestId("perm"),
				answer: { kind: "choice", choiceId: "sometimes", text: undefined },
			}),
		).toThrow(/did not offer/);
	});

	it("ask AskUserQuestion's questions as a question, and answer with the chosen options", () => {
		const adapter = inTurn();
		const input = {
			questions: [
				{
					question: "Which database?",
					header: "Database",
					options: [
						{ label: "SQLite", description: "a file" },
						{ label: "Postgres", description: "a server" },
					],
					multiSelect: false,
				},
				{
					question: "Which features?",
					header: "Features",
					options: [
						{ label: "Auth", description: "" },
						{ label: "Search", description: "" },
					],
					multiSelect: true,
				},
			],
		};
		adapter.received(
			assistantLine("m", [toolUse("toolu_q", "AskUserQuestion", input)]),
		);
		adapter.received(
			canUseTool("q", {
				tool_name: "AskUserQuestion",
				input,
				tool_use_id: "toolu_q",
			}),
		);
		const [request] = adapter.transcript.requests;
		expect(request).toMatchObject({
			entry: "tool:toolu_q",
			subject: {
				kind: "question",
				questions: [
					{
						id: "Which database?",
						header: "Database",
						text: "Which database?",
						options: [
							{ label: "SQLite", description: "a file" },
							{ label: "Postgres", description: "a server" },
						],
						multiSelect: false,
						allowsOther: true,
					},
					{ id: "Which features?", multiSelect: true },
				],
			},
			choices: [{ id: "deny", label: "拒否", tone: "deny", takesText: true }],
		});
		const [line] = adapter.encode({
			kind: "answer",
			request: requestId("q"),
			answer: {
				kind: "answers",
				values: {
					"Which database?": "SQLite",
					"Which features?": ["Auth", "Search"],
				},
			},
		});
		expect(JSON.parse(line!).response.response).toEqual({
			behavior: "allow",
			updatedInput: {
				...input,
				answers: {
					"Which database?": "SQLite",
					"Which features?": "Auth, Search",
				},
			},
		});
	});

	it("say to Claude that a question was not answered, which reads back as no answer", () => {
		const adapter = inTurn();
		const input = {
			questions: ["Which database?", "Which name?"].map((question) => ({
				question,
				header: "",
				options: [{ label: "SQLite", description: "" }],
				multiSelect: false,
			})),
		};
		adapter.received(
			assistantLine("m", [toolUse("toolu_q", "AskUserQuestion", input)]),
		);
		adapter.received(
			canUseTool("q", {
				tool_name: "AskUserQuestion",
				input,
				tool_use_id: "toolu_q",
			}),
		);
		const [line] = adapter.encode({
			kind: "answer",
			request: requestId("q"),
			answer: { kind: "answers", values: { "Which database?": "SQLite" } },
		});
		const { updatedInput } = (
			JSON.parse(line!) as {
				response: {
					response: { updatedInput: { answers: Record<string, string> } };
				};
			}
		).response.response;
		expect(updatedInput.answers["Which name?"]).toBe(UNANSWERED);
		// The CLI records what it was given.
		adapter.received(
			json({
				...(JSON.parse(toolResult("toolu_q", "answered")) as object),
				tool_use_result: updatedInput,
			}),
		);
		expect(entry(adapter, "answer:toolu_q")).toMatchObject({
			answers: [
				{ chosen: ["SQLite"], written: undefined },
				{ chosen: [], written: undefined },
			],
		});
	});

	it("carry a note on each answer as Claude's annotation, so the transcript keeps who answered", () => {
		const adapter = inTurn();
		const input = {
			questions: [
				{
					question: "Which database?",
					header: "Database",
					options: [
						{ label: "Postgres", description: "" },
						{ label: "SQLite", description: "" },
					],
					multiSelect: false,
				},
			],
		};
		adapter.received(
			assistantLine("m", [toolUse("toolu_q", "AskUserQuestion", input)]),
		);
		adapter.received(
			canUseTool("q", {
				tool_name: "AskUserQuestion",
				input,
				tool_use_id: "toolu_q",
			}),
		);
		const [line] = adapter.encode({
			kind: "answer",
			request: requestId("q"),
			answer: {
				kind: "answers",
				values: { "Which database?": "SQLite" },
				notes: { "Which database?": "answered via devhub CLI by Coordinator" },
			},
		});
		expect(JSON.parse(line!).response.response).toEqual({
			behavior: "allow",
			updatedInput: {
				...input,
				answers: { "Which database?": "SQLite" },
				annotations: {
					"Which database?": {
						notes: "answered via devhub CLI by Coordinator",
					},
				},
			},
		});
	});

	it("keep each option's preview", () => {
		const adapter = inTurn();
		const input = {
			questions: [
				{
					question: "Which layout?",
					header: "Layout",
					options: [
						{
							label: "Sidebar",
							description: "",
							preview: "+------+----+\n| menu | .. |\n+------+----+",
						},
						{ label: "Tabs", description: "" },
					],
					multiSelect: false,
				},
			],
		};
		adapter.received(
			assistantLine("m", [toolUse("toolu_q", "AskUserQuestion", input)]),
		);
		adapter.received(
			canUseTool("q", {
				tool_name: "AskUserQuestion",
				input,
				tool_use_id: "toolu_q",
			}),
		);
		expect(adapter.transcript.requests[0]!.subject).toMatchObject({
			kind: "question",
			questions: [
				{
					options: [
						{
							label: "Sidebar",
							preview: "+------+----+\n| menu | .. |\n+------+----+",
						},
						{ label: "Tabs", preview: undefined },
					],
				},
			],
		});
	});

	it("are refused back to the CLI in a malformed shape, and the conversation goes on", () => {
		const adapter = inTurn();
		const step = adapter.received(canUseTool("p", { tool_name: 7, input: {} }));
		// The CLI is not left waiting for an answer.
		expect(step.replies.map((line) => JSON.parse(line))).toEqual([
			{
				type: "control_response",
				response: {
					subtype: "error",
					request_id: "p",
					error: "DevHub does not serve can_use_tool",
				},
			},
		]);
		expect(skippedLines(adapter)).toEqual([
			expect.stringMatching(
				/"control_request\/\(no type\)"|control_request.request.tool_name: expected a string \(CLI 2.1.0\)/,
			),
		]);
		expect(adapter.transcript.requests).toEqual([]);
		stillGoesOn(adapter);
	});
});

describe("an MCP server's elicitation", () => {
	function elicit(
		adapter: ClaudeAdapter,
		request: Record<string, unknown>,
	): PendingRequest {
		const step = adapter.received(
			json({
				type: "control_request",
				request_id: "el-1",
				request: {
					subtype: "elicitation",
					mcp_server_name: "tickets",
					...request,
				},
			}),
		);
		expect(step.replies).toEqual([]);
		return adapter.transcript.requests[0]!;
	}

	function answered(adapter: ClaudeAdapter, answer: RequestAnswer): unknown {
		const [line] = perform(adapter, {
			kind: "answer",
			request: requestId("el-1"),
			answer,
		});
		return JSON.parse(line!);
	}

	it("is the card Codex's is: its form, then Decline and Cancel, and no remembering", () => {
		const adapter = inTurn();
		const request = elicit(adapter, {
			message: "File a ticket",
			mode: "form",
			requested_schema: {
				type: "object",
				properties: {
					title: { type: "string", title: "Title" },
					count: { type: "integer", minimum: 1 },
				},
				required: ["title"],
			},
		});
		expect(request).toEqual({
			id: requestId("el-1"),
			entry: undefined,
			subject: {
				kind: "elicitation",
				server: "tickets",
				message: "File a ticket",
				url: undefined,
				fields: [
					{
						key: "title",
						label: "Title",
						description: undefined,
						required: true,
						input: {
							kind: "text",
							format: undefined,
							minLength: undefined,
							maxLength: undefined,
							default: undefined,
						},
					},
					{
						key: "count",
						label: "count",
						description: undefined,
						required: false,
						input: {
							kind: "number",
							integer: true,
							minimum: 1,
							maximum: undefined,
							default: undefined,
						},
					},
				],
			},
			choices: [
				{ id: "decline", label: "拒否", tone: "deny", takesText: false },
				{
					id: "cancel",
					label: "キャンセル",
					tone: "neutral",
					takesText: false,
				},
			],
		});
	});

	it("is accepted by its form, answered as an ElicitResult with the content typed, and closes", () => {
		const adapter = inTurn();
		elicit(adapter, {
			message: "File a ticket",
			requested_schema: {
				type: "object",
				properties: {
					title: { type: "string" },
					count: { type: "integer" },
				},
			},
		});
		expect(
			answered(adapter, {
				kind: "answers",
				values: { title: "Login fails", count: "3" },
			}),
		).toEqual({
			type: "control_response",
			response: {
				subtype: "success",
				request_id: "el-1",
				response: {
					action: "accept",
					content: { title: "Login fails", count: 3 },
				},
			},
		});
		expect(adapter.transcript.requests).toEqual([]);
	});

	it("with no schema is a plain confirmation, accepted with empty content", () => {
		const adapter = inTurn();
		const request = elicit(adapter, { message: "Go on?" });
		expect(request.subject).toMatchObject({ fields: [], url: undefined });
		expect(answered(adapter, { kind: "answers", values: {} })).toMatchObject({
			response: { response: { action: "accept", content: {} } },
		});
	});

	it.each(["decline", "cancel"] as const)(
		"answers %s with no content",
		(action) => {
			const adapter = inTurn();
			elicit(adapter, {
				message: "Go on?",
				requested_schema: { type: "object", properties: {} },
			});
			expect(
				answered(adapter, {
					kind: "choice",
					choiceId: action,
					text: undefined,
				}),
			).toMatchObject({ response: { response: { action } } });
			expect(adapter.transcript.requests).toEqual([]);
		},
	);

	it("of a page to visit shows the page and is accepted with no content", () => {
		const adapter = inTurn();
		const request = elicit(adapter, {
			message: "Sign in to the tracker",
			mode: "url",
			url: "https://tracker.example.com/auth",
			elicitation_id: "e-1",
		});
		expect(request.subject).toEqual({
			kind: "elicitation",
			server: "tickets",
			message: "Sign in to the tracker",
			url: "https://tracker.example.com/auth",
			fields: [],
		});
		expect(answered(adapter, { kind: "answers", values: {} })).toMatchObject({
			response: { response: { action: "accept" } },
		});
	});

	it("refuses an answer it did not offer, and a form sent unfinished", () => {
		const adapter = inTurn();
		elicit(adapter, {
			message: "File a ticket",
			requested_schema: {
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
		});
		expect(() =>
			adapter.encode({
				kind: "answer",
				request: requestId("el-1"),
				answer: {
					kind: "choice",
					choiceId: "remember:session",
					text: undefined,
				},
			}),
		).toThrow(/did not offer/);
		const fresh = inTurn();
		elicit(fresh, {
			message: "File a ticket",
			requested_schema: {
				type: "object",
				properties: { title: { type: "string" } },
				required: ["title"],
			},
		});
		expect(() =>
			fresh.encode({
				kind: "answer",
				request: requestId("el-1"),
				answer: { kind: "answers", values: { title: "" } },
			}),
		).toThrow(/sent unfinished/);
	});

	it("closes when the CLI cancels it", () => {
		const adapter = inTurn();
		elicit(adapter, { message: "Go on?" });
		adapter.received(
			json({ type: "control_cancel_request", request_id: "el-1" }),
		);
		expect(adapter.transcript.requests).toEqual([]);
	});

	it("of a mode DevHub does not know is refused back to the CLI, and the conversation goes on", () => {
		const adapter = inTurn();
		const step = adapter.received(
			json({
				type: "control_request",
				request_id: "el-1",
				request: {
					subtype: "elicitation",
					mcp_server_name: "tickets",
					message: "Go on?",
					mode: "openai/form",
				},
			}),
		);
		expect(step.replies.map((line) => JSON.parse(line))).toMatchObject([
			{ response: { subtype: "error", request_id: "el-1" } },
		]);
		expect(skippedLines(adapter)).toEqual([
			expect.stringContaining("control_request.request.mode"),
		]);
		expect(adapter.transcript.requests).toEqual([]);
		stillGoesOn(adapter);
	});
});

describe("the person's answer to AskUserQuestion", () => {
	const QUESTIONS = [
		{
			question: "Which database?",
			header: "Database",
			options: [
				{ label: "SQLite", description: "a file" },
				{ label: "Postgres", description: "a server" },
			],
			multiSelect: false,
		},
		{
			question: "Which features?",
			header: "Features",
			options: [
				{ label: "Auth, SSO", description: "" },
				{ label: "Search", description: "" },
				{ label: "Export", description: "" },
			],
			multiSelect: true,
		},
		{
			question: "Which name?",
			header: "Name",
			options: [
				{ label: "devhub", description: "" },
				{ label: "hub", description: "" },
			],
			multiSelect: false,
		},
	];

	/** What the CLI records of the answer: the questions, each answer by its text, and a note. */
	const RECORDED = {
		questions: QUESTIONS,
		answers: {
			"Which database?": "Postgres",
			"Which features?": "Auth, SSO, Search, and CSV, too",
			"Which name?": "workbench",
		},
		annotations: { "Which database?": { notes: "the one we run already" } },
	};

	const ANSWER = {
		kind: "answer",
		id: "answer:toolu_q",
		parent: null,
		answers: [
			{
				header: "Database",
				question: "Which database?",
				chosen: ["Postgres"],
				written: undefined,
				notes: "the one we run already",
				secret: false,
			},
			{
				header: "Features",
				question: "Which features?",
				chosen: ["Auth, SSO", "Search"],
				written: "and CSV, too",
				notes: undefined,
				secret: false,
			},
			{
				header: "Name",
				question: "Which name?",
				chosen: [],
				written: "workbench",
				notes: undefined,
				secret: false,
			},
		],
	};

	function answered(toolUseResult: unknown): string {
		return json({
			type: "user",
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "toolu_q",
						content: "User has answered your questions.",
						is_error: false,
					},
				],
			},
			parent_tool_use_id: null,
			session_id: SESSION,
			tool_use_result: toolUseResult,
		});
	}

	it("is the person's message after the call, read from what the CLI recorded of it", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_q", "AskUserQuestion", { questions: QUESTIONS }),
			]),
		);
		adapter.received(
			canUseTool("q", {
				tool_name: "AskUserQuestion",
				input: { questions: QUESTIONS },
				tool_use_id: "toolu_q",
			}),
		);
		perform(adapter, {
			kind: "answer",
			request: requestId("q"),
			answer: {
				kind: "answers",
				values: {
					"Which database?": "Postgres",
					"Which features?": ["Auth, SSO", "Search", "and CSV, too"],
					"Which name?": "workbench",
				},
			},
		});
		adapter.received(answered(RECORDED));
		const entries = adapter.transcript.entries;
		expect(entries.at(-1)).toEqual(ANSWER);
		expect(entries.at(-2)).toMatchObject({ id: "tool:toolu_q" });
	});

	it("is drawn the same by a replay, which reads only what the CLI printed", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_q", "AskUserQuestion", { questions: QUESTIONS }),
			]),
		);
		adapter.received(answered(RECORDED));
		expect(entry(adapter, "answer:toolu_q")).toEqual(ANSWER);
	});

	it("is drawn the same from a resumed session's file", () => {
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
					toolUse("toolu_q", "AskUserQuestion", { questions: QUESTIONS }),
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
						tool_use_id: "toolu_q",
						content: "User has answered your questions.",
					},
				],
			},
			tool_use_result: RECORDED,
		});
		expect(entry(adapter, "answer:toolu_q")).toEqual(ANSWER);
	});

	it("takes a multi-select answer the CLI recorded as a list", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_q", "AskUserQuestion", { questions: QUESTIONS }),
			]),
		);
		adapter.received(
			answered({
				questions: [QUESTIONS[1]],
				answers: { "Which features?": ["Search", "Export"] },
			}),
		);
		expect(entry(adapter, "answer:toolu_q")).toMatchObject({
			answers: [{ chosen: ["Search", "Export"], written: undefined }],
		});
	});

	/** The CLI's own SDK schema of a permission answer's deny (claude 2.1.328): `{behavior: "deny", message: string, interrupt?, toolUseID?, decisionClassification?}`. */
	function declined(text: string | undefined): unknown {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_q", "AskUserQuestion", { questions: QUESTIONS }),
			]),
		);
		adapter.received(
			canUseTool("q", {
				tool_name: "AskUserQuestion",
				input: { questions: QUESTIONS },
				tool_use_id: "toolu_q",
			}),
		);
		const [line] = adapter.encode({
			kind: "answer",
			request: requestId("q"),
			answer: { kind: "choice", choiceId: "deny", text },
		});
		return JSON.parse(line!);
	}

	it("is declined with a message that is never empty, whatever the person wrote", () => {
		for (const text of [undefined, "", "  \n"]) {
			expect(declined(text)).toEqual({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: "q",
					response: {
						behavior: "deny",
						message: "DevHub でこれらの質問への回答を断られました。",
					},
				},
			});
		}
	});

	it("is declined with the person's own words when they gave some", () => {
		expect(declined(" not now ")).toMatchObject({
			response: { response: { behavior: "deny", message: "not now" } },
		});
	});

	it("is not drawn for questions the person declined", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_q", "AskUserQuestion", { questions: QUESTIONS }),
			]),
		);
		adapter.received(toolResult("toolu_q", "The user declined.", true));
		expect(adapter.transcript.entries.map((each) => each.kind)).toEqual([
			"user",
			"tool",
		]);
	});

	it("ends the call without answers when an answered call's record carries none", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_q", "AskUserQuestion", { questions: QUESTIONS }),
			]),
		);
		adapter.received(answered({ questions: QUESTIONS }));
		expect(entry(adapter, "tool:toolu_q")).toMatchObject({
			status: "succeeded",
			asked: undefined,
		});
		stillGoesOn(adapter);
	});
});

describe("an AskUserQuestion whose options carry previews", () => {
	const LINES = fixture("claude-question-previews.handwritten.ndjson");
	const ASKING = LINES.findIndex(({ line }) => line.includes("can_use_tool"));
	const CALL = LINES.find(
		({ line }) =>
			line.startsWith('{"type":"assistant"') && line.includes("toolu_q1"),
	)!;
	const RESULT = LINES.find(({ line }) => line.includes("tool_use_result"))!;
	const ASKED = (
		JSON.parse(CALL.line) as {
			message: { content: [{ input: { questions: unknown[] } }] };
		}
	).message.content[0].input.questions as {
		question: string;
		options: { label: string; preview?: string }[];
	}[];
	const previews = ASKED[0]!.options.map((option) => option.preview);

	function previewsOf(questions: readonly Question[]) {
		return questions.map((question) =>
			question.options.map((option) => option.preview),
		);
	}

	function askedOfCall(adapter: ClaudeAdapter) {
		const call = entry(adapter, "tool:toolu_q1") as ToolEntry;
		return call.asked!.map(({ question, answer }) => ({
			previews: question.options.map((option) => option.preview),
			chosen: answer.chosen,
		}));
	}

	const RECORD = [
		{ previews, chosen: ["タブ"] },
		{ previews: [undefined, undefined], chosen: ["自動"] },
	];

	it("hands the card every option's preview as written, lines and box-drawing and all, for each question", () => {
		expect(previews.every((each) => each!.includes("\n│"))).toBe(true);
		const adapter = new ClaudeAdapter("boot");
		play(adapter, LINES.slice(0, ASKING + 1));
		const [request] = adapter.transcript.requests;
		expect(request!.subject.kind).toBe("question");
		if (request!.subject.kind !== "question") return;
		expect(previewsOf(request!.subject.questions)).toEqual([
			previews,
			[undefined, undefined],
		]);
		// Before the answer, the call keeps no record of it.
		expect(
			(entry(adapter, "tool:toolu_q1") as ToolEntry).asked,
		).toBeUndefined();
	});

	it("keeps what was asked and chosen on the call once answered, the previews with it, and the answer as the person's message", () => {
		const adapter = new ClaudeAdapter("boot");
		play(adapter, LINES);
		expect(askedOfCall(adapter)).toEqual(RECORD);
		expect(entry(adapter, "answer:toolu_q1")).toMatchObject({
			answers: [{ chosen: ["タブ"] }, { chosen: ["自動"] }],
		});
	});

	it("keeps the same record in a resumed session's file", () => {
		const adapter = new ClaudeAdapter("boot");
		const past = (line: string) => {
			const record = JSON.parse(line) as Record<string, unknown>;
			adapter.received(json({ type: "devhub_history", record }));
		};
		past(CALL.line);
		past(RESULT.line);
		expect(askedOfCall(adapter)).toEqual(RECORD);
	});
});

describe("a call the CLI's own permission check refused", () => {
	function denied(fields: Record<string, unknown>): string {
		return json({
			type: "system",
			subtype: "permission_denied",
			session_id: SESSION,
			tool_name: "Bash",
			decision_reason_type: "classifier",
			decision_reason: "[Modify Shared Resources]",
			message:
				"The classifier judged that this command changes a shared resource.",
			...fields,
		});
	}

	/** `inTurn`, with an Agent call launched in the background as agent-x. */
	function withBackgroundAgent(): ClaudeAdapter {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [
				toolUse("toolu_agent", "Agent", {
					description: "Survey",
					prompt: "survey it",
					subagent_type: "general",
				}),
			]),
		);
		adapter.received(
			json({
				...JSON.parse(toolResult("toolu_agent", "Async agent launched")),
				tool_use_result: {
					isAsync: true,
					status: "async_launched",
					agentId: "agent-x",
				},
			}),
		);
		return adapter;
	}

	it("is said on the call, by who refused it and why, with the CLI's words folded under it", () => {
		const adapter = inTurn();
		adapter.received(
			assistantLine("m", [toolUse("toolu_1", "Bash", { command: "git push" })]),
		);
		adapter.received(denied({ tool_use_id: "toolu_1" }));
		adapter.received(toolResult("toolu_1", "Permission denied.", true));
		expect(entry(adapter, "tool:toolu_1")).toMatchObject({
			status: "denied",
			denial: {
				summary: "自動モードが拒否: Modify Shared Resources",
				detail:
					"The classifier judged that this command changes a shared resource.",
			},
		});
		expect(adapter.transcript.entries.map((each) => each.kind)).toEqual([
			"user",
			"tool",
		]);
	});

	it("is said on a subagent's own call, where that call is drawn", () => {
		const adapter = withBackgroundAgent();
		adapter.received(
			assistantLine(
				"m2",
				[toolUse("toolu_inner", "Bash", { command: "rm -rf shared" })],
				"toolu_agent",
			),
		);
		adapter.received(
			denied({ tool_use_id: "toolu_inner", agent_id: "agent-x" }),
		);
		expect(entry(adapter, "tool:toolu_inner")).toMatchObject({
			parent: "tool:toolu_agent",
			denial: { summary: "自動モードが拒否: Modify Shared Resources" },
		});
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toEqual([]);
	});

	it("is a line in the subagent's transcript when its call is not drawn", () => {
		const adapter = withBackgroundAgent();
		adapter.received(
			denied({ tool_use_id: "toolu_unseen", agent_id: "agent-x" }),
		);
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toMatchObject([
			{
				parent: "tool:toolu_agent",
				level: "info",
				text: NOTICE_WORDS.toolDenied("Bash", "").text,
				quoted: "[Modify Shared Resources]",
				detail: expect.stringContaining(
					"自動モードが拒否: Modify Shared Resources",
				),
			},
		]);
	});

	it("is a line in the conversation only when it names neither a call nor a subagent DevHub knows", () => {
		const adapter = inTurn();
		adapter.received(
			denied({
				tool_use_id: "toolu_unseen",
				agent_id: "agent-unknown",
				decision_reason_type: "rule",
				decision_reason: "Bash(git push:*)",
			}),
		);
		expect(
			adapter.transcript.entries.filter((each) => each.kind === "notice"),
		).toMatchObject([
			{
				parent: null,
				level: "info",
				text: NOTICE_WORDS.toolDenied("Bash", "").text,
				detail: expect.stringContaining("権限ルールが拒否: Bash(git push:*)"),
			},
		]);
	});
});
