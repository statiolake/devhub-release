import { nextMoment } from "../../model/waiting.testKit.js";
import { describe, expect, it } from "vitest";
import { WORKER, world } from "./orchestratorWorld.testKit.js";

describe("the agents' conversations, as the service's tests keep them", () => {
	it("records only what an agent took, keeps them across a restart of DevHub, and drops what a CLI restart took away", async () => {
		let took = true;
		const run = world({ taken: () => Promise.resolve(took) });
		const task = run.service.tasks.newTask({ title: "移行" });
		run.service.tasks.bindTask(task.id, WORKER);
		run.service.memberWords.instruct(task.id, "テストを足して");
		await nextMoment();
		const worker = run.conversation(WORKER);
		expect(
			worker.transcript.sending.map((one) => one.text).join("\n"),
		).toContain("テストを足して");
		const before = worker.written.length;
		took = false;
		run.service.memberWords.instruct(task.id, "やっぱり止めて");
		await nextMoment();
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
