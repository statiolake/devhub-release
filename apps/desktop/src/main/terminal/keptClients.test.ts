import { describe, expect, it } from "vitest";

import { KeptClients } from "./keptClients.js";
import { workspaceTarget, type TerminalTarget } from "./ports.js";

const target = (id: string): TerminalTarget =>
	workspaceTarget("local", id, `/ws/${id}`);

function world(options: { failFirst?: number } = {}) {
	const warmed: string[] = [];
	const cooled: string[] = [];
	const plansEnded: string[] = [];
	const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
	let failures = options.failFirst ?? 0;
	const kept = new KeptClients({
		resolve: (key) => (key.startsWith("gone") ? undefined : target(key)),
		warm: (_target, key) => {
			warmed.push(key);
			if (failures > 0) {
				failures -= 1;
				return Promise.reject(new Error("not yet"));
			}
			return Promise.resolve({
				pool: `pool ${key}`,
				plan: {
					launch: {} as never,
					ended: () => plansEnded.push(key),
				},
			});
		},
		cool: (pool) => cooled.push(pool),
		setTimer: (run, ms) => {
			const timer = { run, ms, cancelled: false };
			timers.push(timer);
			return () => {
				timer.cancelled = true;
			};
		},
	});
	const settle = () => new Promise((done) => setImmediate(done));
	const fire = () => {
		const due = timers.splice(0).filter((timer) => !timer.cancelled);
		for (const timer of due) timer.run();
	};
	return { kept, warmed, cooled, plansEnded, timers, settle, fire };
}

describe("the clients kept attached", () => {
	it("starts one per wanted surface, and only once", async () => {
		const w = world();
		w.kept.keep(["a", "b"]);
		w.kept.keep(["a", "b"]);
		await w.settle();
		expect(w.warmed).toEqual(["a", "b"]);
	});

	it("lets go of a surface no longer wanted: its client cooled, its plan ended", async () => {
		const w = world();
		w.kept.keep(["a", "b"]);
		await w.settle();
		w.kept.keep(["a"]);
		expect(w.cooled).toEqual(["pool b"]);
		expect(w.plansEnded).toEqual(["b"]);
	});

	it("tries again, later each time, when a client would not start", async () => {
		const w = world({ failFirst: 2 });
		w.kept.keep(["a"]);
		await w.settle();
		expect(w.timers.map((timer) => timer.ms)).toEqual([2_000]);
		w.fire();
		await w.settle();
		expect(w.timers.map((timer) => timer.ms)).toEqual([4_000]);
		w.fire();
		await w.settle();
		expect(w.warmed).toEqual(["a", "a", "a"]);
		expect(w.timers).toEqual([]);
	});

	it("starts a client again soon after it ended, while it is still wanted", async () => {
		const w = world();
		w.kept.keep(["a"]);
		await w.settle();
		w.kept.ended("pool a");
		expect(w.plansEnded).toEqual(["a"]);
		expect(w.timers.map((timer) => timer.ms)).toEqual([500]);
		w.fire();
		await w.settle();
		expect(w.warmed).toEqual(["a", "a"]);
	});

	it("starts every client again when the pty host went", async () => {
		const w = world();
		w.kept.keep(["a", "b"]);
		await w.settle();
		w.kept.ended("*");
		w.fire();
		await w.settle();
		expect(w.warmed).toEqual(["a", "b", "a", "b"]);
	});

	it("cools a client that finished starting after it stopped being wanted", async () => {
		const w = world();
		w.kept.keep(["a"]);
		w.kept.keep([]);
		await w.settle();
		expect(w.cooled).toEqual(["pool a"]);
		expect(w.plansEnded).toEqual(["a"]);
	});

	it("waits for a surface that cannot be resolved yet", async () => {
		const w = world();
		w.kept.keep(["gone-1"]);
		await w.settle();
		expect(w.warmed).toEqual([]);
		expect(w.timers).toHaveLength(1);
	});
});
