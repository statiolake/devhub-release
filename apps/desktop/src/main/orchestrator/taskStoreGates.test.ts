import { itemAt } from "../../model/github.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { describe, expect, it } from "vitest";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import { gateRef, taskRef, parseNodeRef } from "../../model/plan.js";
import { planOf } from "../../model/tasksPlan.js";
import { folder, reloaded } from "./taskStore.testKit.js";

describe("an empty gate, deleted the moment it holds nothing", () => {
	const wait = (store: TaskStore, before: readonly string[], what = "Bob") =>
		store.createGate(
			{
				conditions: [{ kind: "external", what }],
				by: { kind: "party", name: "human: Bob" },
				before: before.map((one) => parseNodeRef(one)!),
			},
			2,
		);

	it("goes when the task it held is done, its record on the file", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = wait(store, [`t${String(task.id)}`]);
		store.close(task.id, { what: "完了" }, 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.edges).toEqual([]);
		expect(store.task(task.id)).toBeUndefined();
		expect(store.file.emptiedGates).toEqual([
			{ gate: gate.id, words: "「Bob」", at: 3 },
		]);
		expect(() => store.requireGate(gate.id)).toThrow(
			/gate=1 「「Bob」」 は空になったので消しました。何も止めていませんでした/u,
		);
	});

	it("stays while it holds one open task, and goes with the last", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		const b = store.createTask({ title: "B" }, 1);
		wait(store, [`t${String(a.id)}`, `t${String(b.id)}`]);
		store.close(a.id, { what: "完了" }, 3);
		expect(store.gates()).toHaveLength(1);
		store.close(b.id, { what: "完了" }, 4);
		expect(store.gates()).toEqual([]);
	});

	it("goes when its edge out is removed, recorded on the file", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = wait(store, [`t${String(task.id)}`]);
		store.removeEdges([{ from: gateRef(gate.id), to: taskRef(task.id) }], 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.emptiedGates).toEqual([
			{ gate: gate.id, words: "「Bob」", at: 3 },
		]);
	});

	it("goes in turn when the only gate after it goes", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const second = wait(store, [`t${String(task.id)}`], "後");
		const first = store.createGate(
			{
				conditions: [{ kind: "external", what: "前" }],
				by: { kind: "party", name: "human: Bob" },
				before: [gateRef(second.id)],
			},
			2,
		);
		expect(store.gates()).toHaveLength(2);
		store.close(task.id, { what: "完了" }, 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.emptiedGates.map((one) => one.gate).sort()).toEqual(
			[first.id, second.id].sort(),
		);
	});

	it("is deleted on load when the file kept one", () => {
		const dir = folder({
			[TASKS_FILE]: {
				version: 2,
				nextTask: 2,
				nextEscalation: 1,
				nextGate: 2,
				tasks: [
					{
						id: 1,
						title: "A",
						createdAt: 1,
						updatedAt: 5,
						done: { at: 5 },
						agents: [],
						links: [],
					},
				],
				escalations: [],
				gates: [
					{
						id: 1,
						conditions: [{ kind: "external", what: "Bob" }],
						by: { kind: "party", name: "human: Bob" },
						createdAt: 2,
					},
				],
				edges: [{ from: "g1", to: "t1" }],
			},
		});
		const { store, refused } = TaskStore.load(dir);
		expect(refused).toBeUndefined();
		expect(store.gates()).toEqual([]);
		expect(store.task(taskId(1))).toBeUndefined();
		expect(store.file.emptiedGates).toMatchObject([{ gate: 1, at: 2 }]);
	});
});

// A gate's conditions are edited whole
// (`task gate edit G --until …`), and what is counted from its arming is
// counted from the edit.
describe("a gate's conditions, edited", () => {
	const ITEM = "https://github.com/acme/app/issues/7";
	const OTHER = "https://github.com/acme/app/issues/8";

	it("replaces them whole and counts from the edit: the expectation, the last check, a new item's reading", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = store.createGate(
			{
				conditions: [
					{ kind: "external", what: "Bob" },
					{ kind: "changed", item: itemAt(ITEM) },
				],
				by: { kind: "party", name: "upstream maintainer" },
				before: [taskRef(task.id)],
				expect: { kind: "within", ms: 3_600_000 },
			},
			10,
		);
		const since = {
			state: "open" as const,
			updatedAt: "2026-12-01T00:00:00Z",
			assignees: [],
			lanes: [],
		};
		store.setChangedSince(gate.id, itemAt(ITEM), since);
		store.gateChecked(gate.id, "Slack: まだ", 30);
		expect(planOf(store.file).expectAt(gate.id)).toBe(10 + 3_600_000);
		const edited = store.editGate(
			gate.id,
			{
				until: [
					{ kind: "changed", item: itemAt(ITEM) },
					{ kind: "changed", item: itemAt(OTHER) },
				],
			},
			1_000,
		);
		expect(edited.conditions).toEqual([
			// The same item keeps what it is compared against.
			{ kind: "changed", item: itemAt(ITEM), since },
			{ kind: "changed", item: itemAt(OTHER) },
		]);
		expect(edited.checked).toBeUndefined();
		expect(edited.by).toEqual({ kind: "party", name: "upstream maintainer" });
		// Armed again at the edit: --expect 1h counts from it.
		expect(planOf(store.file).armedAt(gate.id)).toBe(1_000);
		expect(planOf(store.file).expectAt(gate.id)).toBe(1_000 + 3_600_000);
		// Kept across a restart.
		const restarted = reloaded(store);
		expect(planOf(restarted.file).armedAt(gate.id)).toBe(1_000);
	});

	it("counts from when the last thing before it closed, and keeps it across a restart", () => {
		const store = TaskStore.inMemory();
		const first = store.createTask({ title: "A" }, 1);
		const task = store.createTask({ title: "B" }, 2);
		const gate = store.createGate(
			{
				conditions: [{ kind: "external", what: "Bob" }],
				by: { kind: "party", name: "upstream maintainer" },
				before: [taskRef(task.id)],
				after: [taskRef(first.id)],
				expect: { kind: "within", ms: 3_600_000 },
			},
			10,
		);
		expect(planOf(store.file).expectAt(gate.id)).toBeUndefined();
		store.close(first.id, { what: "完了" }, 9_000);
		const restarted = reloaded(store);
		for (const { file } of [store, restarted])
			expect(planOf(file).expectAt(gate.id)).toBe(9_000 + 3_600_000);
	});

	it("counts a gate after another gate from when that one was met", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const party = { kind: "party", name: "upstream maintainer" } as const;
		const conditions = [{ kind: "external", what: "Bob" }] as const;
		const second = store.createGate(
			{
				conditions,
				by: party,
				before: [taskRef(task.id)],
				expect: { kind: "within", ms: 1_000 },
			},
			10,
		);
		const first = store.createGate(
			{ conditions, by: party, before: [gateRef(second.id)] },
			11,
		);
		store.gateMet(first.id, "came", 9_000);
		expect(planOf(store.file).expectAt(second.id)).toBe(10_000);
	});

	it("refuses a clock's gate given more than times without --by, and too many or none", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = store.createGate(
			{
				conditions: [{ kind: "time", at: 5_000 }],
				by: undefined,
				before: [taskRef(task.id)],
			},
			2,
		);
		expect(gate.by).toEqual({ kind: "clock" });
		expect(() =>
			store.editGate(
				gate.id,
				{ until: [{ kind: "external", what: "Bob" }] },
				3,
			),
		).toThrow(/--by clock は時刻だけのゲート用です.*--by/u);
		const moved = store.editGate(
			gate.id,
			{
				until: [{ kind: "external", what: "Bob" }],
				by: { kind: "party", name: "Bob" },
			},
			3,
		);
		expect(moved.by).toEqual({ kind: "party", name: "Bob" });
		expect(() => store.editGate(gate.id, { until: [] }, 4)).toThrow(
			/--until <condition>/u,
		);
		expect(() =>
			store.editGate(
				gate.id,
				{
					until: Array.from({ length: 9 }, (_, n) => ({
						kind: "external" as const,
						what: String(n),
					})),
				},
				4,
			),
		).toThrow(/8 個まで/u);
	});
});
