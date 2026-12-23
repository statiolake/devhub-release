/**
 * The supervisor of the helper processes on fake processes: what counts as a
 * death, which death is the last, and what its client hears of each.
 */

import { describe, expect, it } from "vitest";
import {
	SupervisedProcess,
	type HelperProcess,
	type ProcessEnd,
	type SupervisedOptions,
} from "./supervised.js";

class FakeProcess implements HelperProcess<string, string> {
	readonly told: string[] = [];
	killed = 0;
	#message: (message: string) => void = () => undefined;
	#exit: (code: number) => void = () => undefined;
	postMessage(message: string): void {
		this.told.push(message);
	}
	onMessage(listener: (message: string) => void): void {
		this.#message = listener;
	}
	onExit(listener: (code: number) => void): void {
		this.#exit = listener;
	}
	kill(): void {
		this.killed += 1;
	}
	say(message: string): void {
		this.#message(message);
	}
	exit(code: number): void {
		this.#exit(code);
	}
}

function world(
	options: Partial<
		Pick<SupervisedOptions<string, string>, "started" | "startsAtOnce">
	> = {},
) {
	const processes: FakeProcess[] = [];
	const heard: string[] = [];
	const lines: string[] = [];
	/** What the client was told, in order: ends, then what followed. */
	const events: (ProcessEnd | "restarted" | "gave up")[] = [];
	let at = 0;
	const supervised = new SupervisedProcess<string, string>({
		name: "helper",
		launch: () => {
			const process = new FakeProcess();
			processes.push(process);
			return process;
		},
		follows: { again: "it is started again", givenUp: "main does its work" },
		received: (message) => heard.push(message),
		ended: (end) => events.push(end),
		log: (line) => lines.push(line),
		now: () => at,
		...options,
	});
	supervised.onRestarted(() => events.push("restarted"));
	supervised.onGaveUp(() => events.push("gave up"));
	return {
		supervised,
		processes,
		heard,
		lines,
		events,
		/** The one running dies. */
		die: (code = 1) => {
			processes.at(-1)!.exit(code);
		},
		advance: (ms: number) => {
			at += ms;
		},
	};
}

describe("a helper process", () => {
	it("is started by the first thing that needs it, told what it must know first, and is the one until it ends", () => {
		const w = world({ started: (process) => process.postMessage("settings") });
		expect(w.supervised.running).toBeUndefined();
		expect(w.supervised.generation).toBe(0);
		const first = w.supervised.ensure();
		first.postMessage("work");
		expect(w.supervised.ensure()).toBe(first);
		expect(w.processes).toHaveLength(1);
		expect(w.processes[0]!.told).toEqual(["settings", "work"]);
		expect(w.supervised.generation).toBe(1);
	});

	it("is heard while it is the one running, and never after", () => {
		const w = world();
		w.supervised.ensure();
		w.processes[0]!.say("one");
		w.die();
		w.processes[0]!.say("late");
		w.supervised.ensure();
		w.processes[0]!.say("later");
		w.processes[1]!.say("two");
		expect(w.heard).toEqual(["one", "two"]);
	});
});

describe("a helper process that dies", () => {
	it("tells its client, and is started again by the next thing that needs it", () => {
		const w = world();
		w.supervised.ensure();
		w.die(9);
		expect(w.events).toEqual([
			{ how: "died", code: 9, givenUp: false },
			"restarted",
		]);
		expect(w.lines).toEqual([
			"[devhub] helper ended with exit code 9; it is started again",
		]);
		expect(w.processes).toHaveLength(1);
		expect(w.supervised.available).toBe(true);
		w.supervised.ensure();
		expect(w.processes).toHaveLength(2);
		expect(w.supervised.generation).toBe(2);
	});

	it("is started again at once while there is work for it, after its client let go of what it held", () => {
		let work = true;
		const w = world({ startsAtOnce: () => work });
		const running: unknown[] = [];
		w.supervised.onRestarted(() => running.push(w.supervised.running));
		w.supervised.ensure();
		w.die();
		expect(w.processes).toHaveLength(2);
		work = false;
		w.die();
		expect(w.processes).toHaveLength(2);
		// Whoever hears of the restart finds the new one, if there is one.
		expect(running).toEqual([w.processes[1], undefined]);
	});

	it("is given up on at its third death within a minute, which its client is told with the death", () => {
		const w = world({ startsAtOnce: () => true });
		w.supervised.ensure();
		w.die();
		w.advance(1_000);
		w.die();
		w.advance(58_000);
		expect(w.supervised.available).toBe(true);
		w.die(7);
		expect(w.events.slice(-2)).toEqual([
			{ how: "died", code: 7, givenUp: true },
			"gave up",
		]);
		expect(w.lines.at(-1)).toBe(
			"[devhub] helper ended with exit code 7, 3 times in 60 seconds; main does its work",
		);
		expect(w.supervised.available).toBe(false);
		expect(w.processes).toHaveLength(3);
		expect(() => w.supervised.ensure()).toThrow(/given up on/u);
	});

	it("now and then is started again every time", () => {
		const w = world({ startsAtOnce: () => true });
		w.supervised.ensure();
		for (let death = 0; death < 6; death += 1) {
			w.die();
			w.advance(31_000);
		}
		expect(w.supervised.available).toBe(true);
		expect(w.processes).toHaveLength(7);
		expect(w.events).not.toContain("gave up");
	});

	it("tells whoever asks after it was given up on, too", () => {
		const w = world({ startsAtOnce: () => true });
		w.supervised.ensure();
		for (let death = 0; death < 3; death += 1) w.die();
		let told = 0;
		w.supervised.onGaveUp(() => {
			told += 1;
		});
		expect(told).toBe(1);
	});
});

describe("a helper process that is asked to end", () => {
	it("restarted, is no death, and one given up on is there again with its deaths forgotten", () => {
		const w = world();
		for (let restart = 0; restart < 5; restart += 1) {
			w.supervised.ensure();
			w.supervised.restart();
			// Its own exit, once killed.
			w.die(15);
		}
		expect(w.processes.map((process) => process.killed)).toEqual([
			1, 1, 1, 1, 1,
		]);
		expect(w.events).toEqual(Array(5).fill({ how: "restarted" }));
		expect(w.supervised.available).toBe(true);
		for (let death = 0; death < 3; death += 1) {
			w.supervised.ensure();
			w.die();
		}
		expect(w.supervised.available).toBe(false);
		w.supervised.restart();
		expect(w.supervised.available).toBe(true);
		// Two restarts again before the last.
		for (let death = 0; death < 2; death += 1) {
			w.supervised.ensure();
			w.die();
		}
		expect(w.supervised.available).toBe(true);
	});

	it("disposed of, is killed once, no death, and never started again", () => {
		const w = world({ startsAtOnce: () => true });
		w.supervised.ensure();
		w.supervised.dispose();
		w.supervised.dispose();
		w.die(15);
		w.supervised.restart();
		expect(w.processes).toHaveLength(1);
		expect(w.processes[0]!.killed).toBe(1);
		expect(w.events).toEqual([{ how: "disposed" }]);
		expect(w.lines).toEqual([]);
		expect(w.supervised.available).toBe(false);
		expect(() => w.supervised.ensure()).toThrow(/quitting/u);
	});
});
