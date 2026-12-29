import { HandClock } from "../../../model/clock.testKit.js";
import type { Clock } from "../../../model/clock.js";
import { describe, expect, it } from "vitest";
import { DueTimer } from "./dueSend.js";

describe("DueTimer", () => {
	it("calls once, at its time", () => {
		const clock = new HandClock(0);
		let due = 0;
		const timer = new DueTimer(clock, () => (due += 1));
		timer.arm(1000);
		expect(timer.at).toBe(1000);
		clock.advance(999);
		expect(due).toBe(0);
		clock.advance(1);
		expect(due).toBe(1);
		clock.advance(5000);
		expect(due).toBe(1);
	});

	it("keeps one time, the last it was given, and none once disarmed", () => {
		const clock = new HandClock(0);
		let due = 0;
		const timer = new DueTimer(clock, () => (due += 1));
		timer.arm(1000);
		timer.arm(3000);
		clock.advance(1000);
		expect(due).toBe(0);
		timer.disarm();
		expect(clock.waits.length).toBe(0);
		clock.advance(3000);
		expect(due).toBe(0);
	});

	it("is set again by a timer that fires early", () => {
		const clock = new HandClock(0);
		const early: Clock = {
			now: () => clock.now(),
			after: (ms, then) => clock.after(Math.min(ms, 5000), then),
		};
		let due = 0;
		const timer = new DueTimer(early, () => (due += 1));
		timer.arm(12_000);
		clock.advance(5000);
		clock.advance(5000);
		expect(due).toBe(0);
		expect(timer.at).toBe(12_000);
		clock.advance(2000);
		expect(due).toBe(1);
	});
});
