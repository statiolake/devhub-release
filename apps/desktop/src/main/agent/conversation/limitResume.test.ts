/**
 * Going on after a usage limit, decided from the conversation alone: which
 * stop stands, what is shown, and what is kept for the next DevHub. The
 * conversation's own tests drive it through a CLI's lines
 * (`conversation.test.ts`).
 */

import { RESET_MARGIN_MS } from "../../../model/conversationReadings.js";
import { NO_USAGE } from "../../../model/usage.js";
import { describe, expect, it } from "vitest";
import {
	EMPTY_TRANSCRIPT,
	entryId,
	type ConversationEvent,
	type LimitResume,
	type Transcript,
} from "../../../model/conversation.js";
import { applyEvents } from "../../../model/transcriptFold.js";
import {
	LimitResumer,
	type LimitDecision,
	type LimitResumeSettings,
} from "./limitResume.js";
import { HandClock, RESUME_ON } from "./limitResume.testKit.js";
import type { OwnWords } from "./heldQueue.js";
import { keeperPorts } from "./keeper.testKit.js";

const NOW = 1_800_000_000_000;

const ready = (turn: "none" | "running"): ConversationEvent => ({
	type: "state",
	state: { phase: "ready", turn },
});

function turnEnd(
	id: string,
	resetsAt: number | undefined,
	detail?: string,
): ConversationEvent {
	return {
		type: "entry",
		entry: {
			kind: "turn-end",
			id: entryId(id),
			outcome: "failed",
			detail,
			usage: undefined,
			durationMs: undefined,
			stopped: { kind: "limit", resetsAt },
			answers: [],
		},
	};
}

function limitedTurn(
	id: string,
	resetsAt: number | undefined,
): ConversationEvent[] {
	return [ready("running"), turnEnd(id, resetsAt), ready("none")];
}

/** A resumer watching a conversation that is folded as the test goes. */
function watching(
	settings: () => LimitResumeSettings = () => RESUME_ON,
	keepFails: () => Error | undefined = () => undefined,
) {
	const clock = new HandClock(NOW);
	const kept: (LimitDecision | undefined)[] = [];
	const said: OwnWords[] = [];
	const shown: (LimitResume | undefined)[] = [];
	let transcript: Transcript = EMPTY_TRANSCRIPT;
	const resumer: LimitResumer = new LimitResumer(
		{
			...keeperPorts({
				clock,
				transcript: () => transcript,
				show: (event) => {
					if (event.type === "limit-resume") shown.push(event.resume);
				},
				keepFails,
				kept: (line) => {
					if (line.type === "devhub_limit") kept.push(line.record.stop);
				},
			}),
			// Taken by the test, when it asks.
			say: (words) => {
				said.push(words);
			},
		},
		settings,
	);
	const see = (...events: ConversationEvent[]) => {
		transcript = applyEvents(transcript, events);
		resumer.follow(events);
	};
	return {
		clock,
		kept,
		resumer,
		see,
		shown: () => shown.at(-1),
		said,
	};
}

describe("a stop at a usage limit", () => {
	it("is resumed after its reset, with the margin", () => {
		const { see, shown, kept, clock, said } = watching();
		see(...limitedTurn("t1", NOW + 3_600_000));
		const at = NOW + 3_600_000 + RESET_MARGIN_MS;
		expect(shown()).toEqual({ kind: "scheduled", at });
		expect(kept).toEqual([{ entry: "t1", at }]);
		clock.advance(at - NOW);
		expect(said).toHaveLength(1);
		expect(said[0]!.due()).toBe(true);
		expect(said[0]!.take()).toMatchObject({
			text: "続けて",
			own: { type: "devhub_limit", record: { n: 2, stop: { entry: "t1" } } },
		});
		expect(shown()).toBeUndefined();
	});

	it("is not resumed when its reset has already passed as it is seen", () => {
		const { see, shown, clock } = watching();
		see(...limitedTurn("t1", NOW - 1));
		expect(shown()).toEqual({
			kind: "unscheduled",
			reason:
				"DevHub が読んだときには、もうリセットされていました。続けるにはメッセージを送ってください",
		});
		expect(clock.pending).toBe(0);
	});

	it("learns its reset after it first stood, and is resumed then", () => {
		const { see, shown } = watching();
		see(...limitedTurn("t1", undefined));
		expect(shown()).toMatchObject({ kind: "unscheduled" });
		see(turnEnd("t1", NOW + 60_000));
		expect(shown()).toEqual({
			kind: "scheduled",
			at: NOW + 60_000 + RESET_MARGIN_MS,
		});
	});

	it("resets when the window the CLI reports used up does, however that window reads later", () => {
		const { see, shown, resumer } = watching();
		const window = (usedPercent: number, resetsAt: number) =>
			({
				type: "usage",
				usage: {
					...NO_USAGE,
					rateLimits: [{ window: "5-hour", usedPercent, resetsAt }],
				},
			}) satisfies ConversationEvent;
		see(...limitedTurn("t1", undefined));
		expect(resumer.reported).toBeUndefined();
		see(window(100, NOW + 60_000));
		expect(shown()).toEqual({
			kind: "scheduled",
			at: NOW + 60_000 + RESET_MARGIN_MS,
		});
		// It has reset, and counts again.
		see(window(2, NOW + 7_000_000));
		expect(resumer.reported).toBe(NOW + 60_000);
		// The CLI's own word of the stop is better.
		see(turnEnd("t1", NOW + 90_000));
		expect(resumer.reported).toBe(NOW + 90_000);
		expect(shown()).toEqual({
			kind: "scheduled",
			at: NOW + 90_000 + RESET_MARGIN_MS,
		});
		see(ready("running"));
		expect(resumer.reported).toBeUndefined();
	});

	const WORDS = "You've hit your usage limit. Try again in 2 hours.";

	it("is resumed by the words it failed with, where nothing else says when", () => {
		const { see, shown } = watching();
		see(ready("running"), turnEnd("t1", undefined, WORDS), ready("none"));
		expect(shown()).toEqual({
			kind: "scheduled",
			at: NOW + 2 * 3_600_000 + RESET_MARGIN_MS,
		});
		// The CLI's own time, said after, is the one it goes by.
		see(turnEnd("t1", NOW + 7_000_000, WORDS));
		expect(shown()).toEqual({
			kind: "scheduled",
			at: NOW + 7_000_000 + RESET_MARGIN_MS,
		});
	});

	it("is not timed from words read back from the journal, which do not say when they were said", () => {
		const { see, shown } = watching();
		see(
			{ type: "restoring", restoring: true },
			ready("running"),
			turnEnd("t1", undefined, WORDS),
			ready("none"),
		);
		see({ type: "restoring", restoring: false });
		expect(shown()).toMatchObject({ kind: "unscheduled" });
	});

	it("is over once the CLI is started again on its session", () => {
		const { see, shown, clock, kept } = watching();
		see(...limitedTurn("t1", NOW + 60_000));
		see(
			{ type: "restarted" },
			{
				type: "entry",
				entry: {
					kind: "notice",
					id: entryId("restarted:1"),
					parent: null,
					level: "info",
					text: "Session restarted",
					detail: undefined,
				},
			},
		);
		expect(shown()).toBeUndefined();
		expect(clock.pending).toBe(0);
		expect(kept.at(-1)).toEqual({ entry: "t1" });
	});

	it("is never written when Settings turned it off before it was due", () => {
		let settings: LimitResumeSettings = RESUME_ON;
		const { see, clock, said, kept } = watching(() => settings);
		see(...limitedTurn("t1", NOW + 60_000));
		settings = { ...RESUME_ON, enabled: false };
		clock.advance(60_000 + RESET_MARGIN_MS);
		expect(said).toEqual([]);
		expect(kept.at(-1)).toEqual({ entry: "t1" });
	});

	it("is gone on with as the journal says once it is read back, whatever stops it passes on the way", () => {
		const { see, shown, resumer, kept } = watching();
		see(
			{ type: "restoring", restoring: true },
			...limitedTurn("t1", NOW + 60_000),
		);
		resumer.restore({ n: 1, stop: { entry: "t1", at: NOW + 90_000 } });
		resumer.restore({ n: 2, stop: { entry: "t1" } });
		see(...limitedTurn("t2", NOW + 120_000));
		resumer.restore({ n: 3, stop: { entry: "t2", at: NOW + 150_000 } });
		expect(shown()).toBeUndefined();
		see({ type: "restoring", restoring: false });
		expect(shown()).toEqual({ kind: "scheduled", at: NOW + 150_000 });
		expect(kept).toEqual([]);
	});

	it("is not written once cancelled, and is as it was when that cannot be kept", async () => {
		let fails: Error | undefined = new Error("no space left");
		const { see, shown, resumer, kept, clock, said } = watching(
			() => RESUME_ON,
			() => fails,
		);
		see(...limitedTurn("t1", NOW + 60_000));
		await expect(resumer.cancel()).rejects.toThrow("no space left");
		expect(shown()).toMatchObject({ kind: "scheduled" });
		fails = undefined;
		await resumer.cancel();
		expect(shown()).toBeUndefined();
		expect(kept.at(-1)).toEqual({ entry: "t1" });
		clock.advance(600_000);
		expect(said).toEqual([]);
	});

	it("is not timed where somebody else says when, nor by the DevHub that reads it back", async () => {
		const { see, shown, resumer, kept, clock, said } = watching();
		see(...limitedTurn("t1", NOW + 60_000));
		await resumer.whenTold();
		expect(shown()).toEqual({ kind: "told" });
		expect(kept.at(-1)).toEqual({ entry: "t1", told: true });
		clock.advance(600_000);
		expect(said).toEqual([]);
		// Their words move it on.
		see(ready("running"));
		expect(shown()).toBeUndefined();

		const again = watching();
		again.see(
			{ type: "restoring", restoring: true },
			...limitedTurn("t1", NOW + 60_000),
		);
		again.resumer.restore({ n: 2, stop: { entry: "t1", told: true } });
		again.see({ type: "restoring", restoring: false });
		expect(again.shown()).toEqual({ kind: "told" });
		again.clock.advance(600_000);
		expect(again.said).toEqual([]);
	});

	it("goes on at once on another account, whoever was to say when", async () => {
		const { see, resumer, said } = watching();
		see(...limitedTurn("t1", NOW + 60_000));
		await resumer.whenTold();
		resumer.lifted()!();
		expect(said).toHaveLength(1);
		expect(said[0]!.take()).toMatchObject({ text: RESUME_ON.message });
	});
});
