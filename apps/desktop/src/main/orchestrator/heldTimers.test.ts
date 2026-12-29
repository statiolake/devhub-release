import { describe, expect, it } from "vitest";
import { HandClock } from "../../model/clock.testKit.js";
import { HeldTimers } from "./heldTimers.js";

describe("the Orchestrator's timers", () => {
	it("cancels those still running when the service ends, and only those", () => {
		const clock = new HandClock();
		const timers = new HeldTimers(clock);
		const ran: string[] = [];
		timers.after(1, () => ran.push("fired"));
		timers.after(2, () => ran.push("called off"))();
		timers.after(3, () => ran.push("still running"));
		clock.advance(1);
		expect(clock.waits).toEqual([2]);
		timers.dispose();
		expect(clock.waits).toEqual([]);
		expect(ran).toEqual(["fired"]);
	});

	it("sets none after the service has ended", () => {
		const clock = new HandClock();
		const timers = new HeldTimers(clock);
		timers.dispose();
		timers.after(1, () => undefined)();
		expect(clock.waits).toEqual([]);
	});

	it("runs nothing of a timer that fires after it was called off", () => {
		const fired: (() => void)[] = [];
		const timers = new HeldTimers({
			after: (_ms, run) => {
				fired.push(run);
				return () => undefined;
			},
		});
		const ran: string[] = [];
		timers.after(1, () => ran.push("late"))();
		fired[0]!();
		expect(ran).toEqual([]);
	});
});
