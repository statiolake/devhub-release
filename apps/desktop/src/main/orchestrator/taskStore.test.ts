import {
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TASKS_FILE, TaskStore, type TaskStoreIo } from "./taskStore.js";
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
		expect(
			(loaded.store.file.standings ?? [])
				.filter((one) => one.kind === "gate_removed")
				.map((one) => one.text),
		).toEqual([expect.stringMatching(/gate=1 を %1 から外した: lane-left:/u)]);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("takes a task's rows of the ledger with it when it is done or dropped, said or not, and keeps another's", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		const done = store.createTask({ title: "A" }, 1);
		const dropped = store.createTask({ title: "B" }, 1);
		const open = store.createTask({ title: "C" }, 1);
		const row = (
			id: number,
			kind: "ci_failing" | "stalled",
			given: number,
		) => ({
			subject: `task ${String(id)}`,
			kind,
			marks: "m",
			text: "t",
			at: 1,
			given,
		});
		store.setStandings(
			() => false,
			() => [
				row(done.id, "ci_failing", 1),
				row(done.id, "stalled", 0),
				row(dropped.id, "ci_failing", 0),
				row(open.id, "ci_failing", 1),
			],
		);
		store.complete(done.id, undefined, 2);
		store.drop([dropped.id], "不要", 3);
		expect(store.standings()).toEqual([row(open.id, "ci_failing", 1)]);
		store.flush();
		expect(TaskStore.load(dir).store.standings()).toEqual([
			row(open.id, "ci_failing", 1),
		]);
	});

	it("says a stored row of the ledger that does not read, and writes the file without it", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		store.createTask({ title: "A" }, 1);
		store.flush();
		const file = JSON.parse(
			readFileSync(join(dir, "orchestrator-tasks.json"), "utf8"),
		) as Record<string, unknown>;
		file["standings"] = [
			{
				subject: "task 1",
				kind: "mystery",
				marks: "m",
				text: "t",
				at: 1,
				given: 0,
			},
		];
		writeFileSync(join(dir, "orchestrator-tasks.json"), JSON.stringify(file));
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated).toContain(
			'a stored row of the ledger does not read and was left out: {"subject":"task 1","kind":"mystery"',
		);
		expect(loaded.store.standings()).toEqual([]);
		expect(TaskStore.load(dir).migrated).toBeUndefined();
	});

	it("converts a version-2 file once: the tasks' notices and events become the ledger's rows, their counts kept", () => {
		const task = (id: number, more: Record<string, unknown>) => ({
			id,
			title: `T${String(id)}`,
			createdAt: 1,
			updatedAt: 1,
			agents: [],
			links: [],
			...more,
		});
		const dir = folder({
			[TASKS_FILE]: {
				version: 2,
				nextTask: 4,
				nextEscalation: 8,
				nextGate: 1,
				tasks: [
					task(1, {
						notices: [
							{
								kind: "stalled",
								marks: "f1",
								text: "止まっている",
								at: 2,
								turns: 2,
								raised: 7,
							},
							{
								kind: "question",
								marks: "member_question agent=a request=r",
								text: "質問",
								at: 3,
								turns: 1,
								answered: 4,
							},
							{ kind: "mystery", marks: "m", text: "t", at: 1, turns: 0 },
						],
						events: [
							{
								key: "review_comments acme/app#9",
								text: "未解決 3",
								at: 4,
								count: 3,
								delivered: 5,
							},
							{ key: "workflow_check acme/app#1", text: "直した", at: 6 },
							{ text: "鍵がない", at: 1 },
						],
					}),
					task(2, {
						done: { at: 5 },
						notices: [
							{ kind: "stalled", marks: "f", text: "t", at: 1, turns: 1 },
						],
						events: [{ key: "ci_failing x@y", text: "t", at: 1 }],
					}),
					task(3, {}),
				],
				escalations: [],
				gates: [],
				edges: [],
			},
		});
		const { store, refused, migrated } = TaskStore.load(dir);
		expect(refused).toBeUndefined();
		expect(migrated).toContain("version 5");
		expect(migrated).toContain(
			'a stored row of the ledger does not read and was left out: {"subject":"task 1","text":"鍵がない"',
		);
		expect(migrated).toContain(
			'a stored row of the ledger does not read and was left out: {"subject":"task 1","kind":"mystery"',
		);
		expect(store.standings()).toEqual([
			{
				subject: "task 1",
				kind: "stalled",
				marks: "f1",
				text: "止まっている",
				at: 2,
				given: 2,
				// Its bug (!7) is not in the file: nothing was raised for it.
			},
			{
				subject: "task 1",
				kind: "question",
				marks: "member_question agent=a request=r",
				text: "質問",
				at: 3,
				given: 1,
				answered: 4,
			},
			{
				subject: "task 1",
				kind: "review_comments",
				marks: "acme/app#9",
				text: "未解決 3",
				at: 4,
				count: 3,
				given: 1,
			},
			{
				subject: "task 1",
				kind: "workflow_check",
				marks: "acme/app#1",
				text: "直した",
				at: 6,
				given: 0,
			},
		]);
		expect(store.task(1)).not.toHaveProperty("notices");
		expect(store.task(1)).not.toHaveProperty("events");
		expect(existsSync(join(dir, `${TASKS_FILE}.v2.migrated`))).toBe(true);
		const again = TaskStore.load(dir);
		expect(again.migrated).toBeUndefined();
		expect(again.store.standings()).toEqual(store.standings());
	});

	it("converts a version-3 file once: DevHub's escalations become its prompt and alarm rows on the board, under their numbers; its closed ones go", () => {
		const bug = (id: number, more: Record<string, unknown>) => ({
			id,
			taskId: 1,
			title: "DevHub の不具合: カード",
			question: { markdown: "q", at: 2 },
			links: [],
			origin: "devhub",
			kind: "devhub_bug",
			createdAt: 2,
			...more,
		});
		const dir = folder({
			[TASKS_FILE]: {
				version: 3,
				nextTask: 2,
				nextEscalation: 14,
				nextGate: 1,
				tasks: [
					{
						id: 1,
						title: "T1",
						createdAt: 1,
						updatedAt: 1,
						agents: [],
						links: [],
					},
				],
				escalations: [
					bug(6, { subject: "notice stalled %1" }),
					bug(7, { subject: "github-unread linked-cards" }),
					bug(8, { subject: "card-read %1" }),
					bug(9, { kind: "no_profile" }),
					bug(10, { kind: "proceed", origin: "member" }),
					bug(11, {
						kind: "permission",
						title: "権限の確認: W",
						prompt: { agentId: "w1", requestId: "r1" },
					}),
					bug(12, {
						kind: "member_question",
						prompt: { agentId: "w1", requestId: "q1" },
					}),
					bug(13, { subject: "x", withdrawn: { at: 3 } }),
				],
				standings: [
					{
						subject: "task 1",
						kind: "stalled",
						marks: "f",
						text: "止まっている",
						at: 2,
						given: 2,
						raised: 6,
					},
					{
						subject: "task 1",
						kind: "question",
						marks: "member_question agent=w1 request=q1",
						text: "W が質問して待っている",
						at: 2,
						given: 2,
						raised: 12,
					},
					{
						subject: "devhub",
						kind: "github_unread",
						marks: "d1",
						text: "タスクがリンクする 1 枚のカードを GitHub から読めていない",
						at: 2,
						given: 1,
					},
				],
				gates: [],
				edges: [],
			},
		});
		const { store, refused, migrated } = TaskStore.load(dir);
		expect(refused).toBeUndefined();
		expect(migrated).toContain("converted to version 5");
		// A member's report stays an escalation; no usable profile is the
		// fork pool's to say again.
		expect(store.escalations().map((one) => one.id)).toEqual([10]);
		expect(store.standings()).toEqual([
			// A notice's bug: the notice itself, turned to the person.
			{
				subject: "task 1",
				kind: "stalled",
				marks: "f",
				text: "止まっている",
				at: 2,
				given: 2,
				board: 6,
			},
			// A member's question forwarded: its row, on the board.
			{
				subject: "task 1",
				kind: "question",
				marks: "member_question agent=w1 request=q1",
				text: "W が質問して待っている",
				at: 2,
				given: 2,
				board: 12,
			},
			expect.objectContaining({ kind: "github_unread", board: 7, given: 1 }),
			{
				subject: "task 1",
				kind: "devhub_bug",
				marks: "card-read %1",
				text: "DevHub の不具合: カード\n\nq",
				at: 2,
				given: 1,
				board: 8,
			},
			// A CLI's permission prompt: its row, kept while the prompt is.
			{
				subject: "task 1",
				kind: "permission",
				marks: "agent=w1 request=r1",
				text: "権限の確認: W\n\nq",
				at: 2,
				given: 1,
				board: 11,
			},
		]);
		// The board's count goes on from where it was.
		expect(store.nextEscalationId).toBe(14);
		expect(existsSync(join(dir, `${TASKS_FILE}.v3.migrated`))).toBe(true);
		const again = TaskStore.load(dir);
		expect(again.migrated).toBeUndefined();
		expect(again.store.standings()).toEqual(store.standings());
	});

	it("converts version 4's lists for the main leader into one-off rows of the ledger, once", () => {
		const dir = folder();
		// A version 4 file as DevHub wrote it: a gate taken off and a link
		// change kept for the main leader, beside a row of the ledger.
		writeFileSync(
			join(dir, TASKS_FILE),
			JSON.stringify({
				version: 4,
				nextTask: 2,
				nextEscalation: 1,
				tasks: [
					{
						id: 1,
						title: "A",
						rev: 1,
						premiseRev: 1,
						createdAt: 1,
						updatedAt: 1,
					},
				],
				escalations: [],
				gates: [],
				nextGate: 4,
				edges: [],
				gateNotices: [
					"gate=3 を %1 から外した: カードがもうブロックされていない",
				],
				linkNotices: ["- %1「A」: リンクのラベルを外した (1 件)"],
				standings: [
					{
						subject: "task 1",
						kind: "stalled",
						marks: "",
						text: "止まっている",
						at: 1,
						given: 1,
					},
				],
			}),
		);
		const { store, migrated } = TaskStore.load(dir, undefined, 50);
		expect(migrated).toContain("converted to version 5");
		expect(store.file.version).toBe(5);
		expect(store.file).not.toHaveProperty("gateNotices");
		expect(store.file).not.toHaveProperty("linkNotices");
		expect(store.standings()).toEqual([
			expect.objectContaining({ kind: "stalled", given: 1 }),
			{
				subject: "devhub",
				kind: "gate_removed",
				marks: "gate=3 を %1 から外した: カードがもうブロックされていない",
				text: "gate=3 を %1 から外した: カードがもうブロックされていない",
				at: 50,
				given: 0,
			},
			{
				subject: "devhub",
				kind: "links_changed",
				marks: "- %1「A」: リンクのラベルを外した (1 件)",
				text: "- %1「A」: リンクのラベルを外した (1 件)",
				at: 50,
				given: 0,
			},
		]);
		expect(existsSync(join(dir, `${TASKS_FILE}.v4.migrated`))).toBe(true);
		const again = TaskStore.load(dir, undefined, 60);
		expect(again.migrated).toBeUndefined();
		expect(again.store.standings()).toEqual(store.standings());
	});

	it("numbers a row to the person as it is recorded, from the board's count, and keeps its number", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		store.setStandings(
			(one) => one.kind === "github_unread",
			() => [
				{
					subject: "devhub",
					kind: "github_unread",
					marks: "d1",
					text: "未読",
					at: 1,
					given: 0,
				},
			],
		);
		const first = store.nextEscalationId;
		expect(store.standings()).toEqual([
			expect.objectContaining({ board: first - 1, given: 1 }),
		]);
		store.setStandings(
			(one) => one.kind === "github_unread",
			(rows) => rows.map((one) => ({ ...one, text: "まだ未読" })),
		);
		expect(store.standings()).toEqual([
			expect.objectContaining({ board: first - 1, text: "まだ未読" }),
		]);
		expect(store.nextEscalationId).toBe(first);
		store.flush();
		expect(TaskStore.load(dir).store.standings()).toEqual(store.standings());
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

	it("leaves a version-2 file where it was when its conversion cannot be written, says so, and converts it at the next start", () => {
		const v2 = {
			version: 2,
			nextTask: 3,
			nextEscalation: 1,
			nextGate: 1,
			tasks: [
				{
					id: 1,
					title: "A",
					createdAt: 1,
					updatedAt: 1,
					agents: [],
					links: [],
					events: [{ key: "ci_failing x@y", text: "CI", at: 2 }],
				},
				{
					id: 2,
					title: "B",
					createdAt: 1,
					updatedAt: 1,
					agents: [],
					links: [],
					done: { at: 3 },
					events: [{ key: "conflict z", text: "衝突", at: 2 }],
				},
			],
			escalations: [],
			gates: [],
			edges: [],
		};
		const dir = folder({ [TASKS_FILE]: v2 });
		const path = join(dir, TASKS_FILE);
		const before = readFileSync(path, "utf8");
		const full = new Error("ENOSPC: no space left on device");
		let broken = true;
		const failing = (on: string): TaskStoreIo => ({
			exists: existsSync,
			read: (at) => readFileSync(at, "utf8"),
			write: (at, text) => {
				if (broken && at === on) throw full;
				writeFileSync(at, text);
			},
			moveAside: () => {
				throw new Error("nothing is moved aside");
			},
		});
		const aside = `${path}.v2.migrated`;
		// The converted file not written, then the copy aside not written.
		for (const on of [path, aside]) {
			broken = true;
			rmSync(aside, { force: true });
			const { store, refused, migrated } = TaskStore.load(dir, failing(on));
			expect(refused).toContain("the conversion could not be written (ENOSPC");
			expect(refused).toContain("converted again at the next start");
			// What the conversion did is said all the same; the copy aside
			// is said as what precedes the write, not as done.
			expect(migrated).toContain("version 5");
			expect(migrated).toContain("before the converted one is written");
			expect(readFileSync(path, "utf8")).toBe(before);
			// The session runs on what was read, a done task's rows gone.
			expect(store.standings()).toEqual([
				expect.objectContaining({ subject: "task 1", kind: "ci_failing" }),
			]);
			expect(store.tasks().map((one) => one.id)).toEqual([1]);
			// Nothing changes, nothing is written: quitting leaves the old file.
			store.flush();
			expect(readFileSync(path, "utf8")).toBe(before);
			// The next change is written, the old file copied aside first,
			// whichever write had failed.
			broken = false;
			rmSync(aside, { force: true });
			store.setPinned(1, true);
			store.flush();
			expect(readFileSync(aside, "utf8")).toBe(before);
			expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(5);
			writeFileSync(path, before);
		}
		rmSync(aside, { force: true });
		const next = TaskStore.load(dir);
		expect(next.refused).toBeUndefined();
		expect(next.migrated).toContain("version 5");
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(5);
		expect(readFileSync(aside, "utf8")).toBe(before);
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

	it("converts a version-1 file once on load: the old one copied aside, the waits made gates and edges, its notices and events the ledger's rows", () => {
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
						notices: [
							{ kind: "stalled", marks: "f", text: "止まる", at: 3, turns: 1 },
						],
						events: [
							{ key: "conflict acme/app#5", text: "衝突", at: 4, delivered: 5 },
						],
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
			/converted to the plan and the ledger \(version 5\): no stored status, 1 gates and 2 edges/u,
		);
		expect(existsSync(`${path}.v1.migrated`)).toBe(true);
		expect(store.standings()).toEqual([
			{
				subject: "task 1",
				kind: "stalled",
				marks: "f",
				text: "止まる",
				at: 3,
				given: 1,
			},
			{
				subject: "task 1",
				kind: "conflict",
				marks: "acme/app#5",
				text: "衝突",
				at: 4,
				given: 1,
			},
		]);
		expect(JSON.parse(readFileSync(path, "utf8")).version).toBe(5);
		expect(store.file.edges).toEqual([
			{ from: "t1", to: "t2" },
			{ from: "g1", to: "t2" },
		]);
		// Read again: as it is, nothing converted twice.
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
		expect(
			(again.store.file.standings ?? [])
				.filter((one) => one.kind === "links_changed")
				.map((one) => one.text),
		).toEqual([
			"- %1「A」: acme/app#1 のまま。%2 に acme/app#2 (分けた側は元の前後関係と期限を写し、優先度は元のすぐ下)",
		]);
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
		expect(
			(again.store.file.standings ?? [])
				.filter((one) => one.kind === "links_changed")
				.map((one) => one.text),
		).toEqual([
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
		expect(
			(store.file.standings ?? [])
				.filter((one) => one.kind === "links_changed")
				.map((one) => one.text)
				.at(-1),
		).toBe("- line");
	});
});
