/**
 * The one rule every blind poll is stretched by, and how a wait armed on it
 * snaps back.
 */

import { describe, expect, it } from "vitest";
import {
	paceEvery,
	PollCadence,
	PRESENT,
	stretchFactor,
	type CadenceClock,
} from "./pollCadence.js";
import { IDLE_CHECK_MS, nextIdleCheckMs } from "./presence.js";

/** A clock that runs only when told. */
function fakeClock(): CadenceClock & { advance(ms: number): void } {
	let now = 0;
	let next = 0;
	const timers = new Map<number, { at: number; run: () => void }>();
	return {
		now: () => now,
		setTimeout: (run, ms) => {
			next += 1;
			timers.set(next, { at: now + ms, run });
			return next;
		},
		clearTimeout: (timer) => {
			timers.delete(timer as number);
		},
		advance(ms) {
			const end = now + ms;
			for (;;) {
				const due = [...timers]
					.filter(([, one]) => one.at <= end)
					.sort((a, b) => a[1].at - b[1].at)[0];
				if (due === undefined) break;
				timers.delete(due[0]);
				now = due[1].at;
				due[1].run();
			}
			now = end;
		},
	};
}

describe("stretchFactor", () => {
	it.each([
		[{}, 1],
		[{ onBattery: true }, 1],
		[{ focused: false }, 3],
		[{ focused: false, onBattery: true }, 6],
		[{ focused: false, visible: false }, 10],
		[{ idle: true }, 10],
		[{ focused: false, visible: false, onBattery: true }, 20],
		[{ idle: true, onBattery: true }, 20],
	] as const)("%o is ×%d", (presence, factor) => {
		expect(stretchFactor({ ...PRESENT, ...presence })).toBe(factor);
	});
});

describe("PollCadence", () => {
	it("runs a wait at its base while in front of a person", () => {
		const clock = fakeClock();
		const cadence = new PollCadence(clock);
		const ran: number[] = [];
		cadence.after(300, () => ran.push(clock.now()));
		clock.advance(1_000);
		expect(ran).toEqual([300]);
	});

	it("stretches a wait armed while away, and one already armed", () => {
		const clock = fakeClock();
		const cadence = new PollCadence(clock);
		const ran: string[] = [];
		cadence.after(1_000, () => ran.push(`before@${String(clock.now())}`));
		clock.advance(500);
		cadence.set({ focused: false, visible: false });
		cadence.after(1_000, () => ran.push(`after@${String(clock.now())}`));
		clock.advance(20_000);
		expect(ran).toEqual(["before@10000", "after@10500"]);
	});

	it("snaps back on focus: what is past its base runs at once, the rest at its base", () => {
		const clock = fakeClock();
		const cadence = new PollCadence(clock);
		cadence.set({ focused: false, visible: false });
		const ran: string[] = [];
		cadence.after(300, () => ran.push(`agents@${String(clock.now())}`));
		cadence.after(60_000, () => ran.push(`git@${String(clock.now())}`));
		clock.advance(2_000);
		expect(ran).toEqual([]);
		cadence.set({ focused: true, visible: true });
		clock.advance(0);
		expect(ran).toEqual(["agents@2000"]);
		clock.advance(58_000);
		expect(ran).toEqual(["agents@2000", "git@60000"]);
	});

	it("never runs a wait sooner than its base", () => {
		const clock = fakeClock();
		const cadence = new PollCadence(clock);
		const ran: number[] = [];
		cadence.after(1_000, () => ran.push(clock.now()));
		cadence.set({ focused: false });
		cadence.set({ focused: true });
		clock.advance(999);
		expect(ran).toEqual([]);
		clock.advance(1);
		expect(ran).toEqual([1_000]);
	});

	it("a cancelled wait never runs, factor changes or not", () => {
		const clock = fakeClock();
		const cadence = new PollCadence(clock);
		let ran = false;
		const wait = cadence.after(100, () => {
			ran = true;
		});
		wait.cancel();
		cadence.set({ idle: true });
		cadence.set({ idle: false });
		clock.advance(10_000);
		expect(ran).toBe(false);
	});

	it("says when the factor moves, and only then", () => {
		const cadence = new PollCadence(fakeClock());
		const heard: number[] = [];
		cadence.onChange((factor) => heard.push(factor));
		cadence.set({ focused: false });
		cadence.set({ focused: false });
		cadence.set({ onBattery: true });
		cadence.set({ focused: true });
		expect(heard).toEqual([3, 6, 1]);
	});
});

describe("paceEvery", () => {
	it("is a clock on the pace, stretched and snapped back with it", () => {
		const clock = fakeClock();
		const cadence = new PollCadence(clock);
		const ran: number[] = [];
		const every = paceEvery(
			cadence,
			() => 1_000,
			() => ran.push(clock.now()),
		);
		clock.advance(2_000);
		cadence.set({ focused: false });
		clock.advance(5_500);
		cadence.set({ focused: true });
		clock.advance(0);
		every.cancel();
		clock.advance(10_000);
		expect(ran).toEqual([1_000, 2_000, 5_000, 7_500]);
	});
});

describe("nextIdleCheckMs", () => {
	it("reads again soon while idle, so a return snaps back", () => {
		expect(nextIdleCheckMs(true, 900)).toBe(IDLE_CHECK_MS);
	});

	it("reads again when idleness could first begin while active", () => {
		expect(nextIdleCheckMs(false, 0)).toBe(300_000);
		expect(nextIdleCheckMs(false, 200)).toBe(100_000);
		expect(nextIdleCheckMs(false, 299.9)).toBe(IDLE_CHECK_MS);
	});
});
