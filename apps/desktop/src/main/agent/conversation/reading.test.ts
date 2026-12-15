/**
 * A GUI Agent's conversation, read as the round reads a screen: a status, what
 * it says it is doing, and whether anything is wrong with it.
 */

import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	applyEvents,
	entryId,
	type ConversationEvent,
} from "../../../model/conversation.js";
import { HostLinkFailure } from "./hostLink.js";
import { errorWireAt, NamedFailure, withDetail } from "../../../model/wire.js";
import { agentStop, followsAgain, observeConversation } from "./reading.js";
import { portFailure } from "../../terminal/ports.js";
import { errorFromWire, errorToWire } from "../../agentEngine/protocol.js";

const running: ConversationEvent[] = [
	{ type: "state", state: { phase: "ready", turn: "running" } },
	{
		type: "entry",
		entry: {
			kind: "tool",
			id: entryId("tool:1"),
			parent: null,
			tool: "Bash",
			title: "Bash: npm test",
			input: {},
			status: "running",
			output: undefined,
			spawns: undefined,
			background: undefined,
			outsideSandbox: false,
			plan: undefined,
			denial: undefined,
			change: undefined,
			asked: undefined,
		},
	},
];

describe("reading a conversation", () => {
	it("is its status and activity, with nothing wrong", () => {
		expect(
			observeConversation({
				transcript: applyEvents(EMPTY_TRANSCRIPT, running),
				lost: undefined,
				crashed: undefined,
			}),
		).toEqual({
			status: "working",
			activity: "Bash: npm test",
			contextKey: "-:0",
			failure: undefined,
		});
	});

	it("says the model and effort the session runs on, in its pickers' words", () => {
		const session = {
			...EMPTY_TRANSCRIPT.session,
			model: {
				current: "opus",
				choices: [{ id: "opus", label: "Opus 4.5" }],
			},
			effort: { current: "high", choices: [] },
		};
		expect(
			observeConversation({
				transcript: { ...EMPTY_TRANSCRIPT, session },
				lost: undefined,
				crashed: undefined,
			}).runs,
		).toEqual({ model: "Opus 4.5", effort: "high" });
		// A model that takes no effort: the model alone.
		expect(
			observeConversation({
				transcript: {
					...EMPTY_TRANSCRIPT,
					session: {
						...session,
						effort: { current: undefined, choices: [] },
					},
				},
				lost: undefined,
				crashed: undefined,
			}).runs,
		).toEqual({ model: "Opus 4.5" });
	});

	it("is unknown while connecting, as a screen nobody has read", () => {
		expect(
			observeConversation({
				transcript: EMPTY_TRANSCRIPT,
				lost: undefined,
				crashed: undefined,
			}),
		).toEqual({
			status: "unknown",
			activity: undefined,
			contextKey: "-:0",
			failure: undefined,
		});
	});

	it("is unknown, and says the host is lost, while the journal cannot be followed", () => {
		const lost = new HostLinkFailure("stream_lost", "the journal stopped", 120);
		expect(
			observeConversation({
				transcript: applyEvents(EMPTY_TRANSCRIPT, running),
				lost,
				crashed: undefined,
			}),
		).toEqual({
			status: "unknown",
			activity: undefined,
			failure: {
				code: "conversation_host_lost",
				detail:
					"the journal stopped DevHub tries again each round, and goes on from where it stopped once it can.",
			},
		});
		// Host files gone are not tried again, and it does not say they are.
		expect(
			observeConversation({
				transcript: EMPTY_TRANSCRIPT,
				lost: new HostLinkFailure("state_missing", "gone for good", 0),
				crashed: undefined,
			}).failure,
		).toEqual({ code: "conversation_host_lost", detail: "gone for good" });
	});

	it("is an error, saying what went wrong, when DevHub could not follow it at all", () => {
		expect(
			observeConversation({
				transcript: applyEvents(EMPTY_TRANSCRIPT, running),
				lost: undefined,
				crashed: new Error("home() did not answer"),
			}),
		).toEqual({
			status: "error",
			activity: undefined,
			failure: {
				code: "conversation_failed",
				detail: "home() did not answer",
			},
			// DevHub's own failure, not the provider's: a bug report.
			stop: { kind: "devhub", detail: "home() did not answer" },
		});
	});

	it("is an error, with the mismatch in DevHub's own words, once broken", () => {
		const transcript = applyEvents(EMPTY_TRANSCRIPT, [
			...running,
			{
				type: "state",
				state: {
					phase: "broken",
					failure: {
						code: "protocol_mismatch",
						detail: "assistant.message.content: expected an array",
					},
				},
			},
		]);
		expect(
			observeConversation({ transcript, lost: undefined, crashed: undefined }),
		).toEqual({
			status: "error",
			activity: undefined,
			contextKey: "-:0",
			failure: {
				code: "conversation_protocol_mismatch",
				detail: "assistant.message.content: expected an array",
			},
			stop: {
				kind: "devhub",
				detail: "assistant.message.content: expected an array",
			},
		});
	});

	it("says what stopped it in that failure's own words, never as the wire it travels in", () => {
		// The dialog this reaches draws the detail as it is. A named failure's
		// message is its wire serialised for the IPC boundary, and the dialog
		// once showed `{"code":"settings_refused",…}` for one.
		const wire = withDetail(
			errorWireAt("settings_refused"),
			"/Users/someone/.config/devhub/settings.toml: general.default_view は拒否されました: invalid_default_view. ファイルが直るまで、DevHub はデフォルトで動作します。",
		);
		const observed = observeConversation({
			transcript: EMPTY_TRANSCRIPT,
			lost: undefined,
			crashed: new NamedFailure(wire),
		});
		expect(observed.failure).toEqual({
			code: "conversation_failed",
			detail: `DevHub の設定ファイルを使用できませんでした。${wire.detail ?? ""}`,
		});
		expect(observed.failure?.detail).not.toContain("{");
	});
});

describe("a conversation stopped by a failure, waiting on someone (agentStop)", () => {
	const broken = (code: "not_signed_in" | "refused" | "protocol_mismatch") =>
		applyEvents(EMPTY_TRANSCRIPT, [
			{
				type: "state",
				state: { phase: "broken", failure: { code, detail: `${code} said` } },
			},
		]);
	const ended = (outcome: "failed" | "completed", detail?: string) =>
		applyEvents(EMPTY_TRANSCRIPT, [
			{ type: "state", state: { phase: "ready", turn: "none" } },
			{
				type: "entry",
				entry: {
					kind: "turn-end",
					id: entryId("end:1"),
					outcome,
					detail,
					usage: undefined,
					durationMs: undefined,
					limit: undefined,
					answers: [],
				},
			},
		]);
	const read = (
		transcript: ReturnType<typeof ended>,
		crashed?: Error,
		lost?: HostLinkFailure,
	) => agentStop({ transcript, lost, crashed });

	it("is the person's for what the provider or the CLI did: a sign-in refused, a refusal, a failed turn", () => {
		expect(read(broken("not_signed_in"))).toEqual({
			kind: "sign_in",
			detail: "not_signed_in said",
		});
		expect(read(broken("refused"))).toEqual({
			kind: "failed",
			detail: "refused said",
		});
		expect(read(ended("failed", "API Error: 500 Overloaded"))).toEqual({
			kind: "failed",
			detail: "API Error: 500 Overloaded",
		});
		expect(
			observeConversation({
				transcript: ended("failed", "API Error: 500 Overloaded"),
				lost: undefined,
				crashed: undefined,
			}),
		).toMatchObject({
			status: "error",
			stop: { kind: "failed", detail: "API Error: 500 Overloaded" },
		});
	});

	it("is DevHub's for what DevHub failed on: a line it could not read, a conversation it cannot follow again", () => {
		expect(read(broken("protocol_mismatch"))?.kind).toBe("devhub");
		expect(read(ended("completed"), new Error("a bug in DevHub"))).toEqual({
			kind: "devhub",
			detail: "a bug in DevHub",
		});
	});

	it("is none for a turn that ended well, a turn running, or a link DevHub follows again by itself", () => {
		expect(read(ended("completed"))).toBeUndefined();
		expect(read(applyEvents(EMPTY_TRANSCRIPT, running))).toBeUndefined();
		expect(
			read(
				broken("refused"),
				undefined,
				new HostLinkFailure("stream_lost", "the journal stopped", 120),
			),
		).toBeUndefined();
	});
});

/**
 * Whether Retry is offered for what stopped DevHub following a conversation:
 * the machine failing it, read the same wherever the conversation runs.
 */
describe("following again", () => {
	it("is offered when the machine did not answer, could not be reached or could not run the command", () => {
		for (const code of ["timed_out", "unavailable", "failed"] as const) {
			const failure = portFailure(code);
			expect(followsAgain(failure)).toBe(true);
			// Across the conversation engine's wire, from main's runtime.
			expect(followsAgain(errorFromWire(errorToWire(failure)))).toBe(true);
		}
		expect(
			observeConversation({
				transcript: EMPTY_TRANSCRIPT,
				lost: undefined,
				crashed: portFailure("timed_out"),
			}).failure,
		).toEqual({
			code: "conversation_failed",
			detail: "マシンが時間内に応答しませんでした。terminal runtime timed out",
			retryable: true,
		});
	});

	it("is not offered for DevHub's own failure, nor for one that is not the machine's", () => {
		expect(followsAgain(new TypeError("a bug of DevHub's own"))).toBe(false);
		expect(
			followsAgain(new NamedFailure(errorWireAt("settings_refused"))),
		).toBe(false);
		expect(followsAgain(portFailure("cancelled"))).toBe(false);
	});
});
