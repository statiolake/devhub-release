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
import { followsAgain, observeConversation } from "./reading.js";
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
		});
	});

	it("says what stopped it in that failure's own words, never as the wire it travels in", () => {
		// The dialog this reaches draws the detail as it is. A named failure's
		// message is its wire serialised for the IPC boundary, and the dialog
		// once showed `{"code":"settings_refused",…}` for one.
		const wire = withDetail(
			errorWireAt("settings_refused"),
			"/Users/someone/.config/devhub/settings.toml: general.default_view was refused: invalid_default_view. DevHub is running on its defaults until the file is fixed.",
		);
		const observed = observeConversation({
			transcript: EMPTY_TRANSCRIPT,
			lost: undefined,
			crashed: new NamedFailure(wire),
		});
		expect(observed.failure).toEqual({
			code: "conversation_failed",
			detail: `DevHub could not use its settings file. ${wire.detail ?? ""}`,
		});
		expect(observed.failure?.detail).not.toContain("{");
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
			detail: "The machine did not answer in time. terminal runtime timed out",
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
