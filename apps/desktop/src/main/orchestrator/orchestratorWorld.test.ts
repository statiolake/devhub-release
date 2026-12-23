import { describe, expect, it } from "vitest";
import {
	walkRandom,
	WORKER,
	tick,
	world,
} from "./orchestratorWorld.testKit.js";

describe("the walks' draws (walkRandom)", () => {
	it("steps the LCG exactly, as integer arithmetic does", () => {
		let exact = 100n;
		const random = walkRandom(100);
		for (let k = 0; k < 10_000; k++) {
			exact = (exact * 1_103_515_245n + 12_345n) % 2_147_483_648n;
			expect(random(2_147_483_648)).toBe(Number(exact));
		}
	});

	it("takes each case of a walk's op, and each value of the draw after it, on every seed it walks", () => {
		// The walk draws its op, then the op's own draw: the second must
		// not be fixed by the first (a later of 0, a mode never off).
		for (let seed = 100; seed < 250; seed++) {
			const random = walkRandom(seed);
			const ops = new Set<number>();
			const after = new Set<number>();
			for (let step = 0; step < 300; step++) {
				const op = random(11);
				ops.add(op);
				if (op === 10) after.add(random(4));
			}
			expect([ops.size, after.size], `seed ${String(seed)}`).toEqual([11, 4]);
		}
		const halves = [0, 0];
		const random = walkRandom(7);
		for (let k = 0; k < 4_000; k++) halves[random(2)]! += 1;
		expect(Math.min(...halves)).toBeGreaterThan(1_800);
	});
});

describe("the agents' conversations, as the service's tests keep them", () => {
	it("records only what an agent took, keeps them across a restart of DevHub, and drops what a CLI restart took away", async () => {
		let took = true;
		const run = world({ taken: () => Promise.resolve(took) });
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, [WORKER], "primary");
		run.service.memberWords.instruct(task.id, "テストを足して");
		await tick();
		const worker = run.conversation(WORKER);
		expect(
			worker.transcript.sending.map((one) => one.text).join("\n"),
		).toContain("テストを足して");
		const before = worker.written.length;
		took = false;
		run.service.memberWords.instruct(task.id, "やっぱり止めて");
		await tick();
		expect(worker.written).toHaveLength(before);
		const again = world({
			store: run.store,
			conversations: run.conversations,
		});
		expect(again.conversation(WORKER)).toBe(worker);
		again.restartCli(WORKER);
		expect(worker.transcript.sending).toEqual([]);
		expect(worker.transcript.dropped.length).toBeGreaterThan(0);
		expect(new Set(worker.transcript.dropped.map((one) => one.reason))).toEqual(
			new Set(["cli_gone"]),
		);
		expect(worker.conserved()).toEqual([]);
	});
});
