/**
 * The adapter in its Cursor flavor (`cursor-agent acp`). The handshake and
 * permission lines are shaped as a real `cursor-agent acp` printed them; the
 * `cursor/ask_question` and `cursor/create_plan` requests are written from
 * Cursor's documentation (https://cursor.com/docs/cli/acp), and say so.
 */

import { describe, expect, it } from "vitest";
import { OpenCodeAdapter } from "./adapter.js";

const CWD = "/home/user/project";

function cursor(): OpenCodeAdapter {
	return new OpenCodeAdapter({
		clientVersion: "0.1.0",
		cwd: CWD,
		resumeSessionId: undefined,
		flavor: "cursor",
	});
}

/** What DevHub wrote, handed back through `sent` as the host does. */
function written(target: OpenCodeAdapter, lines: readonly string[]) {
	for (const line of lines) target.sent(line);
	return lines;
}

function parse(
	lines: readonly string[],
): { id?: number; method?: string; params?: unknown; result?: unknown }[] {
	return lines.map((line) => JSON.parse(line) as never);
}

/** Greet the adapter and bring it to a ready session. */
function ready(): OpenCodeAdapter {
	const target = cursor();
	const [init] = parse(written(target, target.opening()));
	expect(init?.method).toBe("initialize");
	const afterInit = target.received(
		JSON.stringify({
			jsonrpc: "2.0",
			id: init!.id,
			result: {
				protocolVersion: 1,
				authMethods: [{ id: "cursor_login", name: "Cursor Login" }],
			},
		}),
	);
	const [auth] = parse(written(target, afterInit.replies));
	expect(auth).toMatchObject({
		method: "authenticate",
		params: { methodId: "cursor_login" },
	});
	const afterAuth = target.received(
		JSON.stringify({ jsonrpc: "2.0", id: auth!.id, result: {} }),
	);
	const [created] = parse(written(target, afterAuth.replies));
	expect(created).toMatchObject({ method: "session/new" });
	target.received(
		JSON.stringify({
			jsonrpc: "2.0",
			id: created!.id,
			result: {
				sessionId: "s1",
				modes: {
					currentModeId: "agent",
					availableModes: [
						{ id: "agent", name: "Agent" },
						{ id: "plan", name: "Plan" },
					],
				},
			},
		}),
	);
	return target;
}

describe("Cursor over ACP", () => {
	it("authenticates with cursor_login before opening a session", () => {
		const target = ready();
		expect(target.transcript.state).toMatchObject({ phase: "ready" });
		expect(target.transcript.session.mode.current).toBe("agent");
	});

	it("opens a request for a permission and answers it with the option chosen", () => {
		const target = ready();
		const step = target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 0,
				method: "session/request_permission",
				params: {
					sessionId: "s1",
					toolCall: {
						toolCallId: "c1",
						title: "`curl https://example.com`",
						kind: "execute",
						status: "pending",
					},
					options: [
						{ optionId: "allow-once", name: "Allow once", kind: "allow_once" },
						{ optionId: "reject-once", name: "Reject", kind: "reject_once" },
					],
				},
			}),
		);
		const opened = step.events.find((event) => event.type === "request-opened");
		expect(opened).toBeDefined();
		if (opened?.type !== "request-opened") return;
		const [reply] = parse(
			written(
				target,
				target.encode({
					kind: "answer",
					request: opened.request.id,
					answer: { kind: "choice", choiceId: "allow-once", text: undefined },
				}),
			),
		);
		expect(reply).toMatchObject({
			id: 0,
			result: { outcome: { outcome: "selected", optionId: "allow-once" } },
		});
	});

	it("cancels a running turn with session/cancel", () => {
		const target = ready();
		const [prompt] = parse(
			written(
				target,
				target.encode({
					kind: "send",
					text: "sleep",
					images: [],
					origin: { kind: "person" },
				} as never),
			),
		);
		expect(prompt).toMatchObject({ method: "session/prompt" });
		const [cancel] = parse(
			written(target, target.encode({ kind: "interrupt" })),
		);
		expect(cancel).toMatchObject({
			method: "session/cancel",
			params: { sessionId: "s1" },
		});
		const ended = target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id: prompt!.id,
				result: { stopReason: "cancelled" },
			}),
		);
		expect(
			ended.events.some(
				(event) =>
					event.type === "entry" &&
					event.entry.kind === "turn-end" &&
					event.entry.outcome === "interrupted",
			),
		).toBe(true);
	});

	// From Cursor's documentation, not a capture.
	it("asks cursor/ask_question's questions and answers with option ids", () => {
		const target = ready();
		const step = target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 7,
				method: "cursor/ask_question",
				params: {
					toolCallId: "c2",
					title: "Need input",
					questions: [
						{
							id: "q1",
							prompt: "Which mode?",
							options: [
								{ id: "agent", label: "Agent" },
								{ id: "plan", label: "Plan" },
							],
							allowMultiple: false,
						},
					],
				},
			}),
		);
		const opened = step.events.find((event) => event.type === "request-opened");
		if (opened?.type !== "request-opened") throw new Error("no request");
		expect(opened.request.subject).toMatchObject({ kind: "question" });
		const [reply] = parse(
			written(
				target,
				target.encode({
					kind: "answer",
					request: opened.request.id,
					answer: { kind: "answers", values: { q1: "Plan" } },
				}),
			),
		);
		expect(reply).toMatchObject({
			id: 7,
			result: {
				outcome: {
					outcome: "answered",
					answers: [{ questionId: "q1", selectedOptionIds: ["plan"] }],
				},
			},
		});
	});

	// From Cursor's documentation, not a capture.
	it("offers cursor/create_plan's plan to accept or reject", () => {
		const target = ready();
		const step = target.received(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 8,
				method: "cursor/create_plan",
				params: {
					toolCallId: "c3",
					name: "Refactor",
					plan: "1. do it",
					todos: [],
				},
			}),
		);
		const opened = step.events.find((event) => event.type === "request-opened");
		if (opened?.type !== "request-opened") throw new Error("no request");
		expect(opened.request.choices.map((choice) => choice.id)).toEqual([
			"accept",
			"reject",
			"cancel",
		]);
		const [reply] = parse(
			written(
				target,
				target.encode({
					kind: "answer",
					request: opened.request.id,
					answer: { kind: "choice", choiceId: "reject", text: "too big" },
				}),
			),
		);
		expect(reply).toMatchObject({
			id: 8,
			result: { outcome: { outcome: "rejected", reason: "too big" } },
		});
	});
});
