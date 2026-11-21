/** The Keep awake switch follows the projection onto the power save blocker. */

import { describe, expect, it } from "vitest";
import { KeepAwake, type PowerBlocker } from "./keepAwake.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";

function snapshot(keepAwake: boolean): AppSnapshotWire {
	return (keepAwake ? { keepAwake: true } : {}) as unknown as AppSnapshotWire;
}

function fakeBlocker(options: { readonly takes: boolean } = { takes: true }) {
	const running = new Set<number>();
	const calls: string[] = [];
	let next = 1;
	const blocker: PowerBlocker = {
		start: () => {
			const id = next++;
			calls.push(`start ${id}`);
			if (options.takes) running.add(id);
			return id;
		},
		stop: (id) => {
			calls.push(`stop ${id}`);
			running.delete(id);
		},
		isStarted: (id) => running.has(id),
	};
	return { blocker, running, calls };
}

describe("KeepAwake", () => {
	it("starts one blocker when switched on and stops it when switched off", () => {
		const { blocker, running, calls } = fakeBlocker();
		const keepAwake = new KeepAwake(blocker);
		keepAwake.observe(snapshot(false));
		keepAwake.observe(snapshot(true));
		keepAwake.observe(snapshot(true));
		expect(running.size).toBe(1);
		keepAwake.observe(snapshot(false));
		keepAwake.observe(snapshot(false));
		expect(running.size).toBe(0);
		expect(calls).toEqual(["start 1", "stop 1"]);
	});

	it("throws when the blocker does not take", () => {
		const { blocker } = fakeBlocker({ takes: false });
		const keepAwake = new KeepAwake(blocker);
		expect(() => keepAwake.observe(snapshot(true))).toThrow(/did not start/);
	});
});
