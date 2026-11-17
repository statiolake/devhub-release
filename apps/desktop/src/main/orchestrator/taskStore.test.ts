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
		expect(store.task(1)).toMatchObject({
			title: "移行",
			memo: { text: "次" },
		});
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
		store.edit(task.id, { memo: "m" }, 2);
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
