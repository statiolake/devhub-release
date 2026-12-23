/** What Codex asks the person besides approvals, and how each answer is written back. */

import { describe, expect, it } from "vitest";
import { CWD, MAIN, outline, ready } from "./adapter.testKit.js";
import { applyEvent } from "../../../../model/transcriptFold.js";

describe("requests that are not approvals", () => {
	it("asks requestUserInput's questions and answers them by id", () => {
		const harness = ready();
		harness.receive({
			id: 7,
			method: "item/tool/requestUserInput",
			params: {
				threadId: MAIN,
				turnId: "turn-1",
				itemId: "ask",
				isBlocking: true,
				autoResolutionMs: null,
				questions: [
					{
						id: "lang",
						header: "Language",
						question: "Which language?",
						isOther: true,
						isSecret: false,
						options: [{ label: "TypeScript", description: "the usual" }],
					},
				],
			},
		});
		const request = harness.transcript.requests[0]!;
		expect(request).toEqual({
			id: "codex/0/7",
			entry: undefined,
			subject: {
				kind: "question",
				questions: [
					{
						id: "lang",
						header: "Language",
						text: "Which language?",
						options: [{ label: "TypeScript", description: "the usual" }],
						multiSelect: false,
						allowsOther: true,
					},
				],
			},
			choices: [],
		});
		expect(() =>
			harness.command({
				kind: "answer",
				request: request.id,
				answer: { kind: "choice", choiceId: "accept", text: undefined },
			}),
		).toThrow(/did not offer/);
		harness.command({
			kind: "answer",
			request: request.id,
			answer: { kind: "answers", values: { lang: "Rust" } },
		});
		expect(harness.lastWrite()).toEqual({
			id: 7,
			result: { answers: { lang: { answers: ["Rust"] } } },
		});
	});

	/** requestUserInput with a question of each kind: options with Other, and a secret. */
	const ASKING = {
		id: 8,
		method: "item/tool/requestUserInput",
		params: {
			threadId: MAIN,
			turnId: "turn-1",
			itemId: "ask",
			isBlocking: true,
			autoResolutionMs: null,
			questions: [
				{
					id: "lang",
					header: "Language",
					question: "Which language?",
					isOther: true,
					isSecret: false,
					options: [
						{ label: "TypeScript", description: "" },
						{ label: "Rust", description: "" },
					],
				},
				{
					id: "token",
					header: "Token",
					question: "Your token?",
					isOther: true,
					isSecret: true,
					options: null,
				},
			],
		},
	};

	it("draws the person's answer as their message once DevHub has written it", () => {
		const harness = ready();
		harness.receive(ASKING);
		expect(harness.transcript.entries).toEqual([]);
		harness.command({
			kind: "answer",
			request: harness.transcript.requests[0]!.id,
			answer: {
				kind: "answers",
				values: { lang: "Zig", token: "not-a-real-token" },
			},
		});
		expect(outline(harness.transcript)).toEqual([
			'answer: Language="Zig", Token=(secret)',
		]);
	});

	it("answers a question left unanswered with an empty list, drawn as no answer", () => {
		const harness = ready();
		harness.receive(ASKING);
		harness.command({
			kind: "answer",
			request: harness.transcript.requests[0]!.id,
			answer: { kind: "answers", values: { token: "x" } },
		});
		expect(harness.lastWrite()).toEqual({
			id: 8,
			result: {
				answers: { lang: { answers: [] }, token: { answers: ["x"] } },
			},
		});
		expect(harness.transcript.entries.at(-1)).toMatchObject({
			answers: [{ chosen: [], written: undefined }, { secret: true }],
		});
	});

	it("draws the same answer from a replay of what DevHub wrote", () => {
		const live = ready();
		live.receive(ASKING);
		live.command({
			kind: "answer",
			request: live.transcript.requests[0]!.id,
			answer: { kind: "answers", values: { lang: "Rust", token: "x" } },
		});
		const replayed = ready();
		replayed.receive(ASKING);
		// A replay feeds `in.log` back to `sent`, as it was written.
		for (const event of replayed.adapter.sent(live.written.at(-1)!).events)
			replayed.transcript = applyEvent(replayed.transcript, event);
		expect(replayed.transcript.entries).toEqual(live.transcript.entries);
		expect(outline(replayed.transcript)).toEqual([
			"answer: Language=Rust, Token=(secret)",
		]);
	});

	it("grants the permissions asked for, for a turn or the session, or grants none", () => {
		const harness = ready();
		harness.receive({
			id: "perm-1",
			method: "item/permissions/requestApproval",
			params: {
				threadId: MAIN,
				turnId: "turn-1",
				itemId: "p",
				environmentId: null,
				startedAtMs: 0,
				cwd: CWD,
				reason: "needs the network",
				permissions: { network: { enabled: true }, fileSystem: null },
			},
		});
		const request = harness.transcript.requests[0]!;
		expect(request.subject).toEqual({
			kind: "tool",
			tool: "permissions",
			title: "追加の権限を許可",
			input: { cwd: CWD, network: { enabled: true } },
			reason: "needs the network",
		});
		expect(request.choices.map((choice) => choice.id)).toEqual([
			"turn",
			"session",
			"decline",
		]);
		harness.command({
			kind: "answer",
			request: request.id,
			answer: { kind: "choice", choiceId: "session", text: undefined },
		});
		expect(harness.lastWrite()).toEqual({
			id: "perm-1",
			result: { permissions: { network: { enabled: true } }, scope: "session" },
		});
	});

	function elicit(harness: ReturnType<typeof ready>, params: object) {
		harness.receive({
			id: 8,
			method: "mcpServer/elicitation/request",
			params: {
				threadId: MAIN,
				turnId: null,
				serverName: "tickets",
				_meta: null,
				...params,
			},
		});
		return harness.transcript.requests[0]!;
	}

	it("offers a form elicitation of no fields as a confirmation, accepted with empty content", () => {
		const harness = ready();
		const request = elicit(harness, {
			mode: "form",
			message: "Allow the tickets server to file one?",
			requestedSchema: { type: "object", properties: {} },
		});
		expect(request.subject).toEqual({
			kind: "elicitation",
			server: "tickets",
			message: "Allow the tickets server to file one?",
			url: undefined,
			fields: [],
		});
		expect(request.choices.map((choice) => choice.id)).toEqual([
			"decline",
			"cancel",
		]);
		harness.command({
			kind: "answer",
			request: request.id,
			answer: { kind: "answers", values: {} },
		});
		expect(harness.lastWrite()).toEqual({
			id: 8,
			result: { action: "accept", content: {}, _meta: null },
		});
	});

	it.each(["decline", "cancel"] as const)(
		"answers an elicitation's %s with no content",
		(action) => {
			const harness = ready();
			const request = elicit(harness, {
				mode: "form",
				message: "Go on?",
				requestedSchema: { type: "object", properties: {} },
			});
			harness.command({
				kind: "answer",
				request: request.id,
				answer: { kind: "choice", choiceId: action, text: undefined },
			});
			expect(harness.lastWrite()).toEqual({
				id: 8,
				result: { action, content: null, _meta: null },
			});
		},
	);

	it("reads a form's fields from its schema and accepts it with their values, typed as the schema says", () => {
		const harness = ready();
		const request = elicit(harness, {
			mode: "form",
			message: "File a ticket",
			requestedSchema: {
				type: "object",
				properties: {
					title: { type: "string", title: "Title", maxLength: 80 },
					email: { type: "string", format: "email" },
					count: { type: "integer", minimum: 1, default: 2 },
					urgent: { type: "boolean", description: "Page someone" },
					team: { type: "string", enum: ["web", "api"] },
					area: {
						type: "string",
						oneOf: [
							{ const: "ui", title: "User interface" },
							{ const: "db", title: "Database" },
						],
					},
					labels: {
						type: "array",
						items: { type: "string", enum: ["bug", "chore"] },
						maxItems: 2,
					},
				},
				required: ["title", "team"],
			},
		});
		expect(request.subject).toMatchObject({
			kind: "elicitation",
			fields: [
				{
					key: "title",
					label: "Title",
					required: true,
					input: { kind: "text", maxLength: 80 },
				},
				{
					key: "email",
					label: "email",
					required: false,
					input: { kind: "text", format: "email" },
				},
				{
					key: "count",
					input: { kind: "number", integer: true, minimum: 1, default: 2 },
				},
				{
					key: "urgent",
					description: "Page someone",
					input: { kind: "boolean", default: undefined },
				},
				{
					key: "team",
					required: true,
					input: {
						kind: "choice",
						multiple: false,
						options: [
							{ value: "web", label: "web" },
							{ value: "api", label: "api" },
						],
					},
				},
				{
					key: "area",
					input: {
						kind: "choice",
						multiple: false,
						options: [
							{ value: "ui", label: "User interface" },
							{ value: "db", label: "Database" },
						],
					},
				},
				{
					key: "labels",
					input: { kind: "choice", multiple: true, maxItems: 2 },
				},
			],
		});
		harness.command({
			kind: "answer",
			request: request.id,
			answer: {
				kind: "answers",
				values: {
					title: "Login fails",
					email: "",
					count: "3",
					urgent: "true",
					team: "api",
					area: "",
					labels: ["bug"],
				},
			},
		});
		expect(harness.lastWrite()).toEqual({
			id: 8,
			result: {
				action: "accept",
				content: {
					title: "Login fails",
					count: 3,
					urgent: true,
					team: "api",
					labels: ["bug"],
				},
				_meta: null,
			},
		});
	});

	it("accepts a URL elicitation, which carries no content, and shows its page", () => {
		const harness = ready();
		const request = elicit(harness, {
			mode: "url",
			message: "Sign in to the tracker",
			url: "https://tracker.example.com/auth",
			elicitationId: "e-1",
		});
		expect(request.subject).toEqual({
			kind: "elicitation",
			server: "tickets",
			message: "Sign in to the tracker",
			url: "https://tracker.example.com/auth",
			fields: [],
		});
		harness.command({
			kind: "answer",
			request: request.id,
			answer: { kind: "answers", values: {} },
		});
		expect(harness.lastWrite()).toEqual({
			id: 8,
			result: { action: "accept", content: null, _meta: null },
		});
	});

	it.each([
		["session", "remember:session"],
		["always", "remember:always"],
	] as const)(
		"offers a confirmation's remembering for %s after Accept, and accepts it with _meta.persist",
		(persist, choiceId) => {
			const harness = ready();
			const request = elicit(harness, {
				mode: "form",
				message: "Allow the tickets server to run file_ticket?",
				requestedSchema: { type: "object", properties: {} },
				_meta: {
					codex_approval_kind: "mcp_tool_call",
					persist: ["session", "always"],
				},
			});
			expect(request.choices).toEqual([
				{
					id: "remember:session",
					label: "このセッションで承認",
					tone: "allow",
					takesText: false,
				},
				{
					id: "remember:always",
					label: "いつも承認",
					tone: "allow",
					takesText: false,
				},
				{ id: "decline", label: "拒否", tone: "deny", takesText: false },
				{
					id: "cancel",
					label: "キャンセル",
					tone: "neutral",
					takesText: false,
				},
			]);
			harness.command({
				kind: "answer",
				request: request.id,
				answer: { kind: "choice", choiceId, text: undefined },
			});
			expect(harness.lastWrite()).toEqual({
				id: 8,
				result: { action: "accept", content: {}, _meta: { persist } },
			});
		},
	);

	it("offers only the remembering _meta.persist names, as one mode or a list, and none it does not know", () => {
		const ids = (meta: unknown) =>
			elicit(ready(), {
				mode: "form",
				message: "Go on?",
				requestedSchema: { type: "object", properties: {} },
				_meta: meta,
			}).choices.map((choice) => choice.id);
		expect(ids({ persist: "always" })).toEqual([
			"remember:always",
			"decline",
			"cancel",
		]);
		expect(ids({ persist: ["forever", "session"] })).toEqual([
			"remember:session",
			"decline",
			"cancel",
		]);
		expect(ids({ codex_approval_kind: "mcp_tool_call" })).toEqual([
			"decline",
			"cancel",
		]);
	});

	it("offers no remembering for a form with fields, as Codex's own UI does not", () => {
		const request = elicit(ready(), {
			mode: "form",
			message: "File a ticket",
			requestedSchema: {
				type: "object",
				properties: { title: { type: "string" } },
			},
			_meta: { persist: ["session", "always"] },
		});
		expect(request.choices.map((choice) => choice.id)).toEqual([
			"decline",
			"cancel",
		]);
	});
});
