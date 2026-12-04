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
				origin: "leader",
				kind: "proceed",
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

describe("one open task per item", () => {
	const ISSUE = "https://github.com/acme/app/issues/94";

	it("refuses a second task for an Issue an open task has, whatever the URL's tail, and says which", () => {
		const { store } = TaskStore.load(folder());
		const first = store.createTask({ title: "A", issue: ISSUE }, 1);
		for (const link of [ISSUE, `${ISSUE}#issuecomment-1`, ISSUE.toUpperCase()])
			expect(() => store.createTask({ title: "B", issue: link }, 2)).toThrow(
				new RegExp(`is already %${String(first.id)} 「A」's`, "u"),
			);
		expect(store.tasks()).toHaveLength(1);
		// Another Issue, or no Issue, is no duplicate.
		store.createTask(
			{ title: "C", issue: "https://github.com/acme/app/issues/95" },
			3,
		);
		store.createTask({ title: "D" }, 4);
		expect(store.tasks()).toHaveLength(3);
	});

	it("allows a new task for an Issue once the open task is done", () => {
		const { store } = TaskStore.load(folder());
		const first = store.createTask({ title: "A", issue: ISSUE }, 1);
		store.complete(first.id, "済み", 2);
		expect(() =>
			store.createTask({ title: "B", issue: ISSUE }, 3),
		).not.toThrow();
	});
});

describe("the graph edited as one change", () => {
	it("removes and adds in one commit, telling the listeners once", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		const b = store.createTask({ title: "B" }, 1);
		const c = store.createTask({ title: "C" }, 1);
		store.addEdges([{ from: taskRef(a.id), to: taskRef(c.id) }], 2);
		let told = 0;
		const seen: string[][] = [];
		store.onChange(() => {
			told += 1;
			seen.push(store.file.edges.map((one) => `${one.from}>${one.to}`));
		});
		store.editEdges(
			{
				remove: [{ from: taskRef(a.id), to: taskRef(c.id) }],
				add: [{ from: taskRef(b.id), to: taskRef(c.id) }],
			},
			3,
		);
		// Never a moment with %3 after nothing.
		expect(told).toBe(1);
		expect(seen).toEqual([["t2>t3"]]);
	});

	it("is refused whole on a cycle in the result, changing nothing", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		const b = store.createTask({ title: "B" }, 1);
		store.addEdges([{ from: taskRef(a.id), to: taskRef(b.id) }], 2);
		const before = store.file;
		expect(() =>
			store.editEdges(
				{
					remove: [],
					add: [{ from: taskRef(b.id), to: taskRef(a.id) }],
				},
				3,
			),
		).toThrow(/cycle/u);
		expect(store.file).toBe(before);
		// The same edge is fine once the one it would cycle with goes.
		store.editEdges(
			{
				remove: [{ from: taskRef(a.id), to: taskRef(b.id) }],
				add: [{ from: taskRef(b.id), to: taskRef(a.id) }],
			},
			4,
		);
		expect(store.file.edges).toEqual([{ from: "t2", to: "t1" }]);
	});

	it("refuses a task not there", () => {
		const store = TaskStore.inMemory();
		const a = store.createTask({ title: "A" }, 1);
		expect(() =>
			store.editEdges(
				{ remove: [], add: [{ from: "t9", to: taskRef(a.id) }] },
				2,
			),
		).toThrow();
		expect(store.file.edges).toEqual([]);
	});
});

describe("a transaction", () => {
	it("tells the listeners once, at the end, with every change in", () => {
		const store = TaskStore.inMemory();
		let told = 0;
		store.onChange(() => {
			told += 1;
		});
		store.transaction(() => {
			const a = store.createTask({ title: "A" }, 1);
			const b = store.createTask({ title: "B" }, 1);
			store.addEdges([{ from: taskRef(a.id), to: taskRef(b.id) }], 1);
			expect(told).toBe(0);
		});
		expect(told).toBe(1);
		expect(store.tasks()).toHaveLength(2);
	});

	it("puts the file back on a throw, and tells nothing", () => {
		const store = TaskStore.inMemory();
		const before = store.file;
		let told = 0;
		store.onChange(() => {
			told += 1;
		});
		expect(() =>
			store.transaction(() => {
				store.createTask({ title: "A" }, 1);
				throw new Error("no");
			}),
		).toThrow("no");
		expect(store.file).toBe(before);
		expect(told).toBe(0);
	});
});

/** A tasks file on disk with task 1 keeping `old` links the old way. */
function oldFile(dir: string, old: Record<string, unknown>): void {
	const { store } = TaskStore.load(dir);
	store.createTask({ title: "A" }, 1);
	store.flush();
	const path = join(dir, TASKS_FILE);
	const raw = JSON.parse(readFileSync(path, "utf8")) as {
		tasks: Record<string, unknown>[];
	};
	const { pulls: _pulls, ...task } = raw.tasks[0]!;
	raw.tasks[0] = { ...task, ...old };
	writeFileSync(path, JSON.stringify(raw));
}

describe("one controlling Issue per task, on load", () => {
	const I1 = "https://github.com/acme/app/issues/1";
	const I2 = "https://github.com/acme/app/issues/2";
	const P1 = "https://github.com/acme/app/pull/10";

	it("splits a stored task with two Issues once, says so, and keeps the list for the main leader", () => {
		const dir = folder();
		oldFile(dir, { links: [I1, I2] });
		const loaded = TaskStore.load(dir, undefined, 5);
		expect(loaded.migrated).toMatch(
			/a task has one controlling Issue and its pull requests now: 1 task\(s\) converted \(%1 split into %1, %2\)/u,
		);
		expect(loaded.store.tasks().map((one) => [one.issue, one.pulls])).toEqual([
			[I1, []],
			[I2, []],
		]);
		expect(loaded.store.task(2)?.title).toBe("A (acme/app#2)");
		// On disk, and never again.
		const again = TaskStore.load(dir, undefined, 6);
		expect(again.migrated).toBeUndefined();
		expect(again.store.tasks()).toHaveLength(2);
		expect(again.store.takeLinkNotices()).toEqual([
			"- %1「A」: acme/app#1 のまま。%2 に acme/app#2 (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下)",
		]);
		expect(again.store.takeLinkNotices()).toEqual([]);
	});

	it("drops other links and labels, and keeps the pull requests waiting for GitHub across a restart", () => {
		const dir = folder();
		oldFile(dir, {
			links: [I1, P1, "https://example.com/spec", "devhub:task/3"],
			linkLabels: { [P1]: "fix" },
			relations: { under: [], notUnder: [{ pr: P1, issue: I1 }] },
		});
		const loaded = TaskStore.load(dir, undefined, 5);
		expect(loaded.store.task(1)).toMatchObject({ issue: I1, pulls: [P1] });
		expect(loaded.store.task(1)).not.toHaveProperty("links");
		expect(loaded.store.task(1)).not.toHaveProperty("linkLabels");
		expect(loaded.store.task(1)).not.toHaveProperty("relations");
		const again = TaskStore.load(dir, undefined, 6);
		expect(again.store.linkChecks()).toEqual([{ task: 1, pulls: [P1] }]);
		expect(again.store.takeLinkNotices()).toEqual([
			"- %1「A」: GitHub の Issue・PR でないリンクを外した: https://example.com/spec devhub:task/3",
			"- %1「A」: リンクのラベルを外した (1 件)",
		]);
	});

	it("holds a PR-only task's pull requests off the task until GitHub says its Issue", () => {
		const dir = folder();
		oldFile(dir, { links: [P1] });
		const { store } = TaskStore.load(dir, undefined, 5);
		expect(store.task(1)).toMatchObject({ pulls: [] });
		expect(store.task(1)?.issue).toBeUndefined();
		expect(store.linkChecks()).toEqual([{ task: 1, pulls: [P1] }]);
		store.settleLinkCheck(
			store.linkChecks()[0]!,
			{ issue: I1, pulls: [P1] },
			"- line",
			7,
		);
		expect(store.task(1)).toMatchObject({ issue: I1, pulls: [P1] });
		expect(store.linkChecks()).toEqual([]);
		expect(store.takeLinkNotices().at(-1)).toBe("- line");
	});
});
