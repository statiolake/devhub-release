/**
 * Going on after a usage limit, decided from the conversation alone: which
 * stop stands, what is shown, and what is kept for the next DevHub. The
 * conversation's own tests drive it through a CLI's lines
 * (`conversation.test.ts`).
 */

import { HandClock } from "../../../model/clock.testKit.js";
import {
	aTurnEndEntry,
	aNoticeEntry,
} from "../../../model/conversation.testKit.js";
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
import { RESUME_OFF, RESUME_ON } from "./limitResume.testKit.js";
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
		entry: aTurnEndEntry({
			id: entryId(id),
			outcome: "failed",
			detail,
			stopped: { kind: "limit", resetsAt },
		}),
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
	orchestrators: () => boolean = () => false,
) {
	const clock = new HandClock(NOW);
	const kept: (LimitDecision | undefined)[] = [];
	const said: OwnWords[] = [];
	const over: boolean[] = [];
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
		{
			orchestrators,
			over: () => {
				over.push(resumer.limit!.over);
			},
		},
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
		over,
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

	it("is resumed when it is seen between its reset and the limit being over", () => {
		const { see, shown, clock, said } = watching();
		see(...limitedTurn("t1", NOW - 1));
		expect(shown()).toMatchObject({ kind: "scheduled" });
		clock.advance(RESET_MARGIN_MS);
		expect(said).toHaveLength(1);
	});

	it("is not resumed when its reset has already passed as it is seen", () => {
		const { see, shown, clock, said } = watching();
		see(...limitedTurn("t1", NOW - RESET_MARGIN_MS));
		expect(shown()).toEqual({
			kind: "unscheduled",
			reason:
				"DevHub が読んだときには、もうリセットされていました。続けるにはメッセージを送ってください",
		});
		clock.advance(600_000);
		expect(said).toEqual([]);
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
					rateLimits: [
						{ window: "5-hour", durationMinutes: 300, usedPercent, resetsAt },
					],
				},
			}) satisfies ConversationEvent;
		see(...limitedTurn("t1", undefined));
		expect(resumer.limit?.resetsAt).toBeUndefined();
		see(window(100, NOW + 60_000));
		expect(shown()).toEqual({
			kind: "scheduled",
			at: NOW + 60_000 + RESET_MARGIN_MS,
		});
		// It has reset, and counts again.
		see(window(2, NOW + 7_000_000));
		expect(resumer.limit?.resetsAt).toBe(NOW + 60_000);
		// The CLI's own word of the stop is better.
		see(turnEnd("t1", NOW + 90_000));
		expect(resumer.limit?.resetsAt).toBe(NOW + 90_000);
		expect(shown()).toEqual({
			kind: "scheduled",
			at: NOW + 90_000 + RESET_MARGIN_MS,
		});
		see(ready("running"));
		expect(resumer.limit?.resetsAt).toBeUndefined();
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
				entry: aNoticeEntry({ id: entryId("restarted:1") }),
			},
		);
		expect(shown()).toBeUndefined();
		expect(clock.waits.length).toBe(0);
		expect(kept.at(-1)).toMatchObject({ entry: "t1", ended: true });
	});

	it("is never written when Settings turned it off before it was due", () => {
		let settings: LimitResumeSettings = RESUME_ON;
		const { see, clock, said, kept } = watching(() => settings);
		see(...limitedTurn("t1", NOW + 60_000));
		settings = { ...RESUME_ON, enabled: false };
		clock.advance(60_000 + RESET_MARGIN_MS);
		expect(said).toEqual([]);
		expect(kept.at(-1)).toMatchObject({ entry: "t1", ended: true });
	});

	it("is shown as Settings has it now, turned off and on while it stands", () => {
		let settings: LimitResumeSettings = RESUME_OFF;
		const { see, shown, resumer, clock, said } = watching(() => settings);
		const turned = (now: LimitResumeSettings) => {
			settings = now;
			resumer.look();
		};
		see(...limitedTurn("t1", NOW + 60_000));
		expect(shown()).toBeUndefined();
		const scheduled = {
			kind: "scheduled",
			at: NOW + 60_000 + RESET_MARGIN_MS,
		};
		turned(RESUME_ON);
		expect(shown()).toEqual(scheduled);
		turned(RESUME_OFF);
		expect(shown()).toBeUndefined();
		expect(resumer.busy).toBe(false);
		turned(RESUME_ON);
		expect(shown()).toEqual(scheduled);
		clock.advance(60_000 + RESET_MARGIN_MS);
		expect(said).toHaveLength(1);
	});

	it("is gone on with as the journal says once it is read back, whatever stops it passes on the way", () => {
		const { see, shown, resumer, kept } = watching();
		see(
			{ type: "restoring", restoring: true },
			...limitedTurn("t1", NOW + 60_000),
		);
		resumer.restore({ n: 1, stop: { entry: entryId("t1"), at: NOW + 90_000 } });
		resumer.restore({ n: 2, stop: { entry: entryId("t1") } });
		see(...limitedTurn("t2", NOW + 120_000));
		resumer.restore({
			n: 3,
			stop: { entry: entryId("t2"), at: NOW + 150_000 },
		});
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
		expect(kept.at(-1)).toEqual({
			entry: "t1",
			resetsAt: NOW + 60_000,
			ended: true,
		});
		clock.advance(600_000);
		expect(said).toEqual([]);
	});

	it("says once more that its limit is over, whoever sends it on, and to nobody once it is gone", () => {
		for (const settings of [RESUME_ON, RESUME_OFF])
			for (const orchestrators of [true, false]) {
				const { see, resumer, clock, over } = watching(
					() => settings,
					undefined,
					() => orchestrators,
				);
				see(...limitedTurn("t1", NOW + 60_000));
				expect(resumer.limit).toEqual({ resetsAt: NOW + 60_000, over: false });
				clock.advance(60_000);
				expect(resumer.limit?.over).toBe(false);
				clock.advance(RESET_MARGIN_MS);
				expect(resumer.limit).toEqual({ resetsAt: NOW + 60_000, over: true });
				expect(over).toEqual([true]);
			}
		const gone = watching();
		gone.see(...limitedTurn("t1", NOW + 60_000));
		gone.see(ready("running"));
		expect(gone.resumer.limit).toBeUndefined();
		gone.clock.advance(600_000);
		expect(gone.over).toEqual([]);
	});

	it("has a loop wait for the reset, and for the stopped turn first where that is gone on with", async () => {
		const over = NOW + 60_000 + RESET_MARGIN_MS;
		const off = watching(() => RESUME_OFF);
		off.see(...limitedTurn("t1", NOW + 60_000));
		expect(off.resumer.loopWaits).toEqual({ for: "reset", at: over });
		off.clock.advance(60_000);
		expect(off.resumer.loopWaits).toEqual({ for: "reset", at: over });
		off.clock.advance(RESET_MARGIN_MS);
		expect(off.resumer.loopWaits).toBeUndefined();

		const on = watching();
		on.see(...limitedTurn("t1", NOW + 60_000));
		expect(on.resumer.loopWaits).toEqual({ for: "resume", at: over });
		await on.resumer.cancel();
		expect(on.resumer.loopWaits).toEqual({ for: "reset", at: over });

		const sentOn = watching(undefined, undefined, () => true);
		sentOn.see(...limitedTurn("t1", NOW + 60_000));
		sentOn.clock.advance(600_000);
		expect(sentOn.resumer.loopWaits).toEqual({ for: "orchestrator" });

		const unknown = watching(() => RESUME_OFF);
		unknown.see(...limitedTurn("t1", undefined));
		unknown.clock.advance(600_000);
		expect(unknown.resumer.loopWaits).toEqual({ for: "word" });
	});

	it("knows after a restart when a limit resets that only its words said, resumed or not", async () => {
		const resetsAt = NOW + 2 * 3_600_000;
		const stop = [
			ready("running"),
			turnEnd("t1", undefined, WORDS),
			ready("none"),
		] as const;
		const off = watching(() => RESUME_OFF);
		off.see(...stop);
		const cancelled = watching();
		cancelled.see(...stop);
		await cancelled.resumer.cancel();
		for (const [before, settings] of [
			[off, RESUME_OFF],
			[cancelled, RESUME_ON],
		] as const) {
			const again = watching(() => settings);
			again.see({ type: "restoring", restoring: true }, ...stop);
			again.resumer.restore({ n: 9, stop: before.kept.at(-1) });
			again.see({ type: "restoring", restoring: false });
			expect(again.shown()).toBeUndefined();
			expect(again.resumer.loopWaits).toEqual({
				for: "reset",
				at: resetsAt + RESET_MARGIN_MS,
			});
		}
	});

	describe("of an Agent the Orchestrator sends on", () => {
		const sentOn = (settings = RESUME_ON) => {
			let members = true;
			const all = watching(
				() => settings,
				undefined,
				() => members,
			);
			return {
				...all,
				member: (is: boolean) => {
					members = is;
					all.resumer.look();
				},
			};
		};

		it("is not timed here, nor by the DevHub that reads it back, which knows its reset still", () => {
			const { see, shown, kept, clock, said } = sentOn();
			see(ready("running"), turnEnd("t1", undefined, WORDS), ready("none"));
			const resetsAt = NOW + 2 * 3_600_000;
			expect(shown()).toEqual({ kind: "told" });
			expect(kept).toEqual([{ entry: "t1", resetsAt }]);
			clock.advance(3 * 3_600_000);
			expect(said).toEqual([]);
			// Their words move it on.
			see(ready("running"));
			expect(shown()).toBeUndefined();

			const again = sentOn();
			again.see(
				{ type: "restoring", restoring: true },
				ready("running"),
				turnEnd("t1", undefined, WORDS),
				ready("none"),
			);
			again.resumer.restore({ n: 2, stop: { entry: entryId("t1"), resetsAt } });
			again.see({ type: "restoring", restoring: false });
			expect(again.shown()).toEqual({ kind: "told" });
			expect(again.resumer.limit).toEqual({ resetsAt, over: false });
		});

		it("is the clock's once its task is closed, before the reset", () => {
			const { see, shown, member, clock, said } = sentOn();
			see(...limitedTurn("t1", NOW + 60_000));
			member(false);
			expect(shown()).toEqual({
				kind: "scheduled",
				at: NOW + 60_000 + RESET_MARGIN_MS,
			});
			// And theirs again, as it comes to be a member.
			member(true);
			expect(shown()).toEqual({ kind: "told" });
			clock.advance(600_000);
			expect(said).toEqual([]);
		});

		it("is not gone on with by itself where its task is closed after the reset: nobody asked for that so late", () => {
			const { see, shown, member, clock, said } = sentOn();
			see(...limitedTurn("t1", NOW + 60_000));
			clock.advance(600_000);
			member(false);
			expect(shown()).toMatchObject({ kind: "unscheduled" });
			clock.advance(600_000);
			expect(said).toEqual([]);
		});

		it("says nothing any more once its task is closed, where Settings has it not gone on with or the person cancelled it", async () => {
			const off = sentOn(RESUME_OFF);
			off.see(...limitedTurn("t1", NOW + 60_000));
			expect(off.shown()).toEqual({ kind: "told" });
			off.member(false);
			expect(off.shown()).toBeUndefined();

			const cancelled = sentOn();
			cancelled.member(false);
			cancelled.see(...limitedTurn("t1", NOW + 60_000));
			await cancelled.resumer.cancel();
			cancelled.member(true);
			expect(cancelled.shown()).toEqual({ kind: "told" });
			cancelled.member(false);
			expect(cancelled.shown()).toBeUndefined();
		});

		it("does not say that the Orchestrator resumes it where nothing says when the limit resets", () => {
			const { see, shown } = sentOn();
			see(...limitedTurn("t1", undefined));
			expect(shown()).toMatchObject({ kind: "unscheduled" });
			see(turnEnd("t1", NOW + 60_000));
			expect(shown()).toEqual({ kind: "told" });
		});

		it("is over for the clock where an earlier DevHub left it to the Orchestrator for good", () => {
			const { see, shown, resumer, clock, said, member } = sentOn();
			member(false);
			see(
				{ type: "restoring", restoring: true },
				...limitedTurn("t1", NOW + 60_000),
			);
			resumer.restore({
				n: 2,
				stop: { entry: entryId("t1"), told: true } as LimitDecision,
			});
			see({ type: "restoring", restoring: false });
			expect(shown()).toBeUndefined();
			clock.advance(600_000);
			expect(said).toEqual([]);
		});
	});

	it("goes on at once on another account, whoever was to say when", () => {
		const { see, resumer, said } = watching(undefined, undefined, () => true);
		see(...limitedTurn("t1", NOW + 60_000));
		resumer.lifted()!();
		expect(said).toHaveLength(1);
		expect(said[0]!.take()).toMatchObject({ text: RESUME_ON.message });
	});
});
