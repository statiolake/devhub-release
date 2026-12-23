import { describe, expect, it } from "vitest";
import { AWAY_LOOK_MS, NetworkWatch, SETTLING_MS } from "./networkWatch.js";

function watched() {
	const net = { online: true };
	const clock = { now: 1_000 };
	let timer: { ms: number; run: () => void } | undefined;
	let told = 0;
	const watch = new NetworkWatch({
		online: () => net.online,
		now: () => clock.now,
		setTimer: (ms, run) => {
			const mine = { ms, run };
			timer = mine;
			return {
				cancel: () => {
					if (timer === mine) timer = undefined;
				},
			};
		},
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
		timer: () => timer,
		/** The look due while it is away. */
		tick: () => {
			const due = timer!;
			timer = undefined;
			clock.now += due.ms;
			due.run();
		},
	};
}

describe("the network's watch", () => {
	it("tells of its going and its coming back, once each, looking again while it is away", () => {
		const run = watched();
		run.watch.look();
		expect([run.watch.away, run.told(), run.timer()]).toEqual([
			false,
			0,
			undefined,
		]);
		run.net.online = false;
		run.watch.look();
		expect(run.watch.away).toBe(true);
		expect(run.told()).toBe(1);
		expect(run.timer()?.ms).toBe(AWAY_LOOK_MS);
		run.tick();
		run.tick();
		expect(run.told()).toBe(1);
		run.net.online = true;
		run.tick();
		expect(run.watch.away).toBe(false);
		expect(run.watch.backAt).toBe(run.clock.now);
		expect(run.told()).toBe(2);
		expect(run.timer()).toBeUndefined();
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
		run.clock.now += 60_000;
		expect(run.watch.excuses()).toBe(true);
		run.watch.look();
		run.clock.now += SETTLING_MS - 1;
		expect(run.watch.excuses()).toBe(true);
		run.clock.now += 1;
		expect(run.watch.excuses()).toBe(false);
	});

	it("takes a wake for a return, once; one with no network waits for it", () => {
		const run = watched();
		run.watch.woke();
		expect(run.watch.backAt).toBe(run.clock.now);
		expect(run.told()).toBe(1);
		run.net.online = false;
		run.clock.now += 5_000;
		run.watch.woke();
		expect(run.watch.away).toBe(true);
		expect(run.watch.backAt).toBe(1_000);
		run.net.online = true;
		run.watch.woke();
		expect(run.watch.backAt).toBe(run.clock.now);
		expect(run.told()).toBe(3);
	});
});
