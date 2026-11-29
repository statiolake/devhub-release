import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TASKS_FILE, TaskStore } from "./taskStore.js";
import { gateRef, taskRef } from "../../model/plan.js";

function folder(files: Record<string, unknown> = {}): string {
	const dir = mkdtempSync(join(tmpdir(), "tasks-"));
	for (const [name, value] of Object.entries(files))
		writeFileSync(
			join(dir, name),
			typeof value === "string" ? value : JSON.stringify(value),
		);
	return dir;
}

describe("the task store on disk", () => {
	it("deletes a stored lane gate (lane-left:) on load, and says so once", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const task = store.createTask({ title: "A" }, 1);
		store.flush();
		const file = JSON.parse(
			readFileSync(join(dir, "orchestrator-tasks.json"), "utf8"),
		) as Record<string, unknown>;
		file["gates"] = [
			{
				id: 1,
				conditions: [
					{ kind: "lane-left", item: "https://github.com/acme/app/issues/1" },
				],
				by: { kind: "party", name: "human" },
				createdAt: 1,
			},
		];
		file["edges"] = [{ from: "g1", to: `t${String(task.id)}` }];
		file["nextGate"] = 2;
		writeFileSync(join(dir, "orchestrator-tasks.json"), JSON.stringify(file));
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated).toMatch(/gate=1 \(lane-left:\) deleted on load/u);
		expect(loaded.store.gates()).toEqual([]);
		expect(loaded.store.file.edges).toEqual([]);
		expect(loaded.store.file.gateNotices).toEqual([
			expect.stringMatching(/gate=1 を %1 から外した: lane-left:/u),
		]);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("starts empty with nothing there, and keeps every change", () => {
		const dir = folder();
		const { store, refused, migrated } = TaskStore.load(dir);
		expect([refused, migrated]).toEqual([undefined, undefined]);
		const task = store.createTask({ title: "A" }, 1);
		store.raise(
			{
				taskId: task.id,
				title: "q",
				markdown: "b",
				recommendation: { text: "r", reversible: true },
			},
			2,
		);
		// Written once the burst is over (`TASKS_WRITE_DELAY_MS`), or now.
		store.flush();
		const again = TaskStore.load(dir).store;
		expect(again.tasks().map((one) => one.title)).toEqual(["A"]);
		expect(again.escalations()).toHaveLength(1);
		expect(again.nextEscalationId).toBe(2);
	});

	it("converts the files from before tasks once, and moves them aside", () => {
		const dir = folder({
			"escalations.json": {
				version: 1,
				next: 2,
				escalations: [
					{
						id: 1,
						title: "移行",
						entries: [{ role: "orchestrator", markdown: "?", at: 1 }],
						agents: [],
						links: [],
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
			"orchestrator-memos.json": {
				version: 2,
				memos: [{ subject: "esc 1", text: "次", at: 2 }],
			},
			"orchestrator-kept.json": { version: 1, kept: {} },
			"orchestrator-priorities.json": { version: 1, priorities: {} },
		});
		const { store, migrated } = TaskStore.load(dir, undefined, 5);
		expect(migrated).toMatch(
			/converted to 1 tasks \(1 open\) and 1 escalations/u,
		);
		expect(store.task(1)).toMatchObject({ title: "移行" });
		expect(store.task(1)).not.toHaveProperty("memo");
		expect(readdirSync(dir).toSorted()).toEqual([
			"escalations.json.migrated",
			"orchestrator-kept.json.migrated",
			"orchestrator-memos.json.migrated",
			"orchestrator-priorities.json.migrated",
			TASKS_FILE,
		]);
		// Once: loaded again, it is the tasks file.
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("moves a file that does not read aside, and says so", () => {
		const dir = folder({ [TASKS_FILE]: "{ not json" });
		const { store, refused } = TaskStore.load(dir);
		expect(refused).toMatch(/could not be read/u);
		expect(store.tasks()).toEqual([]);
		expect(readFileSync(join(dir, `${TASKS_FILE}.corrupt`), "utf8")).toBe(
			"{ not json",
		);
	});

	it("tells its listeners after each change", () => {
		const store = TaskStore.inMemory();
		let told = 0;
		store.onChange(() => (told += 1));
		const task = store.createTask({ title: "A" }, 1);
		store.edit(task.id, { title: "B" }, 2);
		store.complete(task.id, undefined, 3);
		expect(told).toBe(3);
	});

	it("converts a version-1 file once on load: the old one moved aside, the waits made gates and edges", () => {
		const dir = folder();
		const path = join(dir, TASKS_FILE);
		writeFileSync(
			path,
			JSON.stringify({
				version: 1,
				nextTask: 3,
				nextEscalation: 1,
				tasks: [
					{
						id: 1,
						title: "A",
						status: "in_progress",
						links: [],
						agents: [],
						createdAt: 1,
						updatedAt: 1,
					},
					{
						id: 2,
						title: "B",
						status: "waiting",
						until: [{ kind: "task-done", task: 1 }],
						checkAt: 50,
						links: [],
						agents: [],
						createdAt: 2,
						updatedAt: 2,
					},
				],
				escalations: [],
			}),
		);
		const { store, migrated } = TaskStore.load(dir, undefined, 10);
		expect(migrated).toMatch(
			/converted to the plan \(version 2\): no stored status, 1 gates and 2 edges/u,
		);
		expect(existsSync(`${path}.v1.migrated`)).toBe(true);
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(2);
		expect(store.file.edges).toEqual([
			{ from: "t1", to: "t2" },
			{ from: "g1", to: "t2" },
		]);
		// Read again: version 2 as it is, nothing converted twice.
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("places a task in the plan when it is made, refusing a cycle whole", () => {
		const store = TaskStore.inMemory();
		store.createTask({ title: "A" }, 1);
		const b = store.createTask(
			{ title: "B", after: ["t1"], deadline: 10 * 3_600_000 },
			2,
		);
		expect(store.file.edges).toEqual([{ from: "t1", to: "t2" }]);
		expect(b.deadline).toMatchObject({ setAt: 2, weight0: 4 * 3_600_000 });
		expect(() =>
			store.createTask({ title: "C", after: ["t2"], before: ["t1"] }, 3),
		).toThrow(/makes a cycle/u);
		expect(store.tasks()).toHaveLength(2);
	});
});

describe("an empty gate, deleted the moment it holds nothing", () => {
	const wait = (store: TaskStore, before: readonly string[], what = "Bob") =>
		store.createGate(
			{
				conditions: [{ kind: "external", what }],
				by: { kind: "party", name: "human: Bob" },
				before: before as `t${number}`[],
			},
			2,
		);

	it("goes when the task it held is done, its record on the file", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = wait(store, [`t${String(task.id)}`]);
		store.complete(task.id, undefined, 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.edges).toEqual([]);
		expect(store.task(task.id)).toBeUndefined();
		expect(store.file.emptiedGates).toEqual([
			{ gate: gate.id, words: "「Bob」", at: 3 },
		]);
		expect(() => store.requireGate(gate.id)).toThrow(
			/gate=1 「「Bob」」 was deleted as empty: it held nothing/u,
		);
	});

	it("stays while it holds one open task, and goes with the last", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		const b = store.createTask({ title: "B" }, 1);
		wait(store, [`t${String(a.id)}`, `t${String(b.id)}`]);
		store.complete(a.id, undefined, 3);
		expect(store.gates()).toHaveLength(1);
		store.complete(b.id, undefined, 4);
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
		store.complete(task.id, undefined, 3);
		expect(store.gates()).toEqual([]);
		expect(store.file.emptiedGates?.map((one) => one.gate).sort()).toEqual(
			[first.id, second.id].sort(),
		);
	});

	it("goes when a question takes it off the task it alone held, as one rule", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const gate = wait(store, [`t${String(task.id)}`]);
		const made = store.raise(
			{
				taskId: task.id,
				title: "q",
				markdown: "b",
				recommendation: { text: "r", reversible: true },
			},
			3,
		);
		expect(made.gatesReleased).toMatchObject([{ id: gate.id, whole: true }]);
		expect(store.gates()).toEqual([]);
		expect(store.file.emptiedGates).toMatchObject([{ gate: gate.id }]);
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
		expect(store.task(1)).toBeUndefined();
		expect(store.file.emptiedGates).toMatchObject([{ gate: 1, at: 5 }]);
	});
});
