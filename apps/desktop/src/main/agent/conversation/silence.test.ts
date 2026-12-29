import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	type Transcript,
} from "../../../model/conversation.js";
import { applyEvents } from "../../../model/transcriptFold.js";
import {
	READY,
	user,
	aSendingMessage,
} from "../../../model/conversation.testKit.js";
import { Silence } from "./silence.js";

const WAITS: Transcript = {
	...EMPTY_TRANSCRIPT,
	sending: [aSendingMessage({ id: "sent:1", text: "やって" })],
};

describe("since when words wait though nothing goes on", () => {
	it("starts at the write, and holds while nothing changes", () => {
		const silence = new Silence();
		silence.folded(WAITS, 5);
		silence.folded(WAITS, 700_000);
		expect(silence.since).toBe(5);
	});

	it("starts again whenever the entries change", () => {
		const silence = new Silence();
		silence.folded(WAITS, 5);
		const { entries } = applyEvents(EMPTY_TRANSCRIPT, [
			READY,
			user("u", "前の言葉"),
		]);
		silence.folded({ ...WAITS, entries }, 900);
		expect(silence.since).toBe(900);
	});

	it.each([
		["a turn is open: a long tool call is a turn at work", { turnOpen: true }],
		["nothing written waits", { sending: [] }],
		[
			"the conversation is taken back",
			{ state: { phase: "ready", turn: "rewinding" } },
		],
	] as const)("does not run while %s", (_, more) => {
		const silence = new Silence();
		silence.folded(WAITS, 5);
		silence.folded({ ...WAITS, ...more } as Transcript, 700_000);
		expect(silence.since).toBeUndefined();
	});

	it("is the earlier of what is written and what is held, each over by itself", () => {
		const silence = new Silence();
		silence.held(true, 3);
		silence.folded(WAITS, 5);
		silence.held(true, 9);
		expect(silence.since).toBe(3);
		silence.held(false, 10);
		expect(silence.since).toBe(5);
		silence.folded(EMPTY_TRANSCRIPT, 11);
		expect(silence.since).toBeUndefined();
	});
});
