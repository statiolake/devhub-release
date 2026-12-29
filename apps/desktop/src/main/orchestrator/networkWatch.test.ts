import { HandClock } from "../../model/clock.testKit.js";
import { describe, expect, it } from "vitest";
import { AWAY_LOOK_MS, NetworkWatch, SETTLING_MS } from "./networkWatch.js";

function watched() {
	const net = { online: true };
	const clock = new HandClock(1_000);
	let told = 0;
	const watch = new NetworkWatch({
		online: () => net.online,
		now: clock.now,
		after: clock.after,
		changed: () => {
			told += 1;
		},
		log: () => undefined,
	});
	return {
		net,
		clock,
		watch,
		told: () => told,
		/** The look due while it is away. */
		tick: () => {
			clock.advance(AWAY_LOOK_MS);
		},
	};
}

describe("the network's watch", () => {
	it("tells of its going and its coming back, once each, looking again while it is away", () => {
		const run = watched();
		run.watch.look();
		expect([run.watch.away, run.told(), run.clock.waits]).toEqual([
			false,
			0,
			[],
		]);
		run.net.online = false;
		run.watch.look();
		expect(run.watch.away).toBe(true);
		expect(run.told()).toBe(1);
		expect(run.clock.waits).toEqual([AWAY_LOOK_MS]);
		run.tick();
		run.tick();
		expect(run.told()).toBe(1);
		run.net.online = true;
		run.tick();
		expect(run.watch.away).toBe(false);
		expect(run.watch.backAt).toBe(run.clock.now());
		expect(run.told()).toBe(2);
		expect(run.clock.waits).toEqual([]);
	});

	it("excuses what fails while it is away and for its settling after, never else", () => {
		const run = watched();
		expect(run.watch.excuses()).toBe(false);
		run.net.online = false;
		// Seen by the asking itself, which has it looked at and leaves what a
		// pass under way goes by as it is.
		expect(run.watch.excuses()).toBe(true);
		expect([run.watch.away, run.told()]).toEqual([false, 1]);
		run.watch.look();
		expect(run.watch.away).toBe(true);
		run.net.online = true;
		run.clock.jump(60_000);
		expect(run.watch.excuses()).toBe(true);
		run.watch.look();
		run.clock.jump(SETTLING_MS - 1);
		expect(run.watch.excuses()).toBe(true);
		run.clock.jump(1);
		expect(run.watch.excuses()).toBe(false);
	});

	it("takes a wake for a return, once; one with no network waits for it", () => {
		const run = watched();
		run.watch.woke();
		expect(run.watch.backAt).toBe(run.clock.now());
		expect(run.told()).toBe(1);
		run.net.online = false;
		run.clock.jump(5_000);
		run.watch.woke();
		expect(run.watch.away).toBe(true);
		expect(run.watch.backAt).toBe(1_000);
		run.net.online = true;
		run.watch.woke();
		expect(run.watch.backAt).toBe(run.clock.now());
		expect(run.told()).toBe(3);
	});
});
