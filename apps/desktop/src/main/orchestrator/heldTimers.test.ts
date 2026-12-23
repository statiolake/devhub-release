import { describe, expect, it } from "vitest";
import { HeldTimers } from "./heldTimers.js";

/** Timers that fire when told to, and say which were cancelled. */
function clock() {
	const set: { readonly ms: number; fire: () => void; cancelled: boolean }[] =
		[];
	const timers = new HeldTimers((ms, run) => {
		const one = { ms, fire: run, cancelled: false };
		set.push(one);
		return {
			cancel: () => {
				one.cancelled = true;
			},
		};
	});
	return { set, timers };
}

describe("the Orchestrator's timers", () => {
	it("cancels those still running when the service ends, and only those", () => {
		const { set, timers } = clock();
		const ran: string[] = [];
		timers.set(1, () => ran.push("fired"));
		timers.set(2, () => ran.push("called off")).cancel();
		timers.set(3, () => ran.push("still running"));
		set[0]!.fire();
		timers.dispose();
		expect(ran).toEqual(["fired"]);
		expect(set.map((one) => one.cancelled)).toEqual([false, true, true]);
	});

	it("sets none after the service has ended", () => {
		const { set, timers } = clock();
		timers.dispose();
		timers.set(1, () => undefined).cancel();
		expect(set).toEqual([]);
	});

	it("runs nothing of a timer that fires after it was called off", () => {
		const { set, timers } = clock();
		const ran: string[] = [];
		timers.set(1, () => ran.push("late")).cancel();
		set[0]!.fire();
		expect(ran).toEqual([]);
	});
});
