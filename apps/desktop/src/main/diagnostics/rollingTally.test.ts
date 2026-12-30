import { describe, expect, it } from "vitest";
import { HandClock } from "../../model/clock.testKit.js";
import { RollingTally } from "./rollingTally.js";

const A_SECOND = 1_000;
const A_MINUTE = 60_000;

describe("counting inside the window", () => {
	it("counts what happened", () => {
		const clock = new HandClock();
		const tally = new RollingTally(A_MINUTE, 60, clock.now);
		tally.record();
		tally.record();
		expect(tally.count()).toBe(2);
	});

	it("keeps each key's count to itself", () => {
		const clock = new HandClock();
		const tally = new RollingTally(A_MINUTE, 60, clock.now);
		tally.record("this-mac");
		tally.record("the-other-one");
		tally.record("the-other-one");
		expect(tally.totals()).toEqual(
			new Map([
				["this-mac", 1],
				["the-other-one", 2],
			]),
		);
	});

	it("forgets what has left the window", () => {
		const clock = new HandClock();
		const tally = new RollingTally(A_MINUTE, 60, clock.now);
		tally.record();
		clock.advance(A_MINUTE + A_SECOND);
		expect(tally.count()).toBe(0);
	});

	it("keeps counting across the ring coming round again", () => {
		const clock = new HandClock();
		const tally = new RollingTally(A_MINUTE, 60, clock.now);
		for (let minute = 0; minute < 10; minute += 1) {
			for (let second = 0; second < 60; second += 1) {
				if (second > 0) clock.advance(A_SECOND);
				tally.record();
			}
			expect(tally.count()).toBe(60);
			clock.advance(A_SECOND);
		}
	});

	it("says nothing about a key nothing has said lately", () => {
		const clock = new HandClock();
		const tally = new RollingTally(A_MINUTE, 60, clock.now);
		tally.record("a-machine-that-went-away");
		clock.advance(A_MINUTE + A_SECOND);
		expect(tally.totals().size).toBe(0);
	});
});

describe("what it costs", () => {
	it("holds a fixed amount however many events there are", () => {
		const clock = new HandClock();
		const buckets = 60;
		const tally = new RollingTally(A_MINUTE, buckets, clock.now);
		for (let i = 0; i < 1_000_000; i += 1) {
			tally.record();
		}
		expect(tally.count()).toBe(1_000_000);
		expect(tally.buckets).toBe(buckets);
		// They all happened in one bucket.
		expect(tally.retained()).toBe(1);
	});

	it("holds a fixed amount however long nobody reads it", () => {
		const clock = new HandClock();
		const tally = new RollingTally(A_MINUTE, 60, clock.now);
		for (let i = 0; i < 100_000; i += 1) {
			tally.record();
			clock.advance(10);
		}
		expect(tally.retained()).toBe(tally.buckets);
		expect(tally.count()).toBeLessThanOrEqual(6_000);
	});

	it("holds a fixed amount however many keys go past", () => {
		const clock = new HandClock();
		const tally = new RollingTally(A_MINUTE, 60, clock.now);
		for (let i = 0; i < 100_000; i += 1) {
			tally.record(`identity-${String(i)}`);
			clock.advance(10);
		}
		// A hundred identities a second across sixty buckets.
		expect(tally.retained()).toBeLessThanOrEqual(6_000);
	});
});

describe("a tally that could not answer", () => {
	it("refuses a window with no buckets rather than dividing by zero", () => {
		expect(() => new RollingTally(A_MINUTE, 0)).toThrow(/at least one/);
	});

	it("refuses a window of no time", () => {
		expect(() => new RollingTally(0)).toThrow(/needs a window/);
	});
});
