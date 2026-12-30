/**
 * An old tasks file whose numbers are no numbers of anything: every other
 * record is kept, what is left out is said, and the file stays as it was.
 */

import { aTaskNumber } from "../../model/ids.testKit.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { releaseFolders } from "./personPictures.js";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import { folder, idsIn, nodeIn } from "./taskStore.testKit.js";

const BAD = [0, -1, 1.5];

const task = (id: number, more: Record<string, unknown> = {}) => ({
	id,
	title: `task ${String(id)}`,
	status: "in_progress",
	links: [],
	agents: [],
	createdAt: 1,
	updatedAt: 1,
	...more,
});

const waiting = (id: number, on: number) =>
	task(id, { status: "waiting", until: [{ kind: "task-done", task: on }] });

const v1 = (tasks: readonly unknown[]) => ({
	version: 1,
	nextTask: 9,
	nextEscalation: 1,
	tasks,
	escalations: [],
});

const asked = (id: number) => ({
	id,
	title: `question ${String(id)}`,
	links: [],
	agents: [],
	entries: [{ role: "orchestrator", markdown: "Which?", at: 5 }],
	createdAt: 5,
	updatedAt: 5,
});

describe("a damaged file of an old version", () => {
	it.each(
		BAD.flatMap((bad) => [
			[
				`a waiting task numbered ${String(bad)}`,
				v1([task(1), waiting(bad, 1)]),
				[1],
				[`タスク「task ${String(bad)}」（番号 ${String(bad)}）`],
			] as const,
			[
				`a wait on a task numbered ${String(bad)}`,
				v1([task(bad), waiting(1, bad)]),
				[1],
				[
					`タスク「task ${String(bad)}」（番号 ${String(bad)}）`,
					`%1 の待ち（タスク ${String(bad)} の完了）`,
				],
			] as const,
			[
				`version 7's task numbered ${String(bad)}`,
				{ ...v1([task(bad), task(2)]), version: 7 },
				[2],
				[`タスク「task ${String(bad)}」（番号 ${String(bad)}）`],
			] as const,
		]),
	)(
		"%s: that record is set aside and said, the rest is read",
		(_what, file, kept, left) => {
			const dir = folder({ [TASKS_FILE]: file });
			const { store, refused, migrated } = TaskStore.load(dir);
			expect(store.tasks().map((one) => one.number)).toEqual(kept);
			// What it held is not all known: nothing is judged over by it.
			expect(store.lost).toBe(true);
			const copy = join(dir, `${TASKS_FILE}.v${String(file.version)}.migrated`);
			expect(refused?.summary).toContain(`${String(left.length)} 件`);
			expect(refused?.detail).toContain(left.join("、"));
			expect(refused?.detail).toContain(copy);
			expect(migrated?.[0]).toContain(`it is whole in the copy.`);
			expect(migrated?.at(-1)).toContain(`is kept as ${copy}.`);
			expect(JSON.parse(readFileSync(copy, "utf8"))).toEqual(file);
			expect(existsSync(join(dir, `${TASKS_FILE}.corrupt`))).toBe(false);
			// Read again, it is still said, until the person lets go of it.
			const again = TaskStore.load(dir);
			expect(again.refused).toEqual(refused);
			expect(again.store.lost).toBe(true);
			again.store.letGoUnread();
			again.store.flush();
			const last = TaskStore.load(dir);
			expect(last.refused).toBeUndefined();
			expect(last.store.lost).toBe(false);
		},
	);

	const question = (id: unknown, taskId: unknown, title: string) => ({
		id,
		taskId,
		title,
		question: { markdown: "Which?", at: 5 },
		links: [],
		createdAt: 5,
		origin: "leader",
		kind: "question",
	});
	const gate = (id: unknown, by: unknown = { kind: "clock" }) => ({
		id,
		conditions: [{ kind: "time", at: 9e15 }],
		by,
		createdAt: 5,
	});

	it.each([8, 9, 10, 11])(
		"a whole file of version %d with a bad number of every kind: each bad record is left out by itself, the rest is as it was",
		(version) => {
			const trouble = (id: unknown, taskId: unknown, title: string) => ({
				id,
				taskId,
				blocking: false,
				origin: "leader",
				title,
				markdown: "本文",
				at: 5,
			});
			const file = {
				version,
				nextTask: 9,
				nextEscalation: 9,
				tasks: [
					{ ...task(1), rev: 1 },
					{ ...task(0), title: "zero" },
					{ ...task(2), rev: 1 },
					{ ...task(2), title: "two again" },
					{ ...task(3), id: "3", title: "a word" },
					{
						...task(4),
						rev: 1,
						escalationAnswers: [
							{
								escalation: 7,
								at: 5,
								title: "kept",
								answers: [{ text: "A" }],
								contact: "no agent",
							},
							{
								escalation: -7,
								at: 5,
								title: "lost",
								answers: [{ text: "B" }],
							},
						],
					},
				],
				escalations: [
					question(1, 1, "kept"),
					question(-2, 1, "minus"),
					question(3, 1.5, "no task"),
					question(4, 3, "on the word"),
				],
				[version < 11 && version > 8 ? "bugReports" : "troubles"]:
					version === 8
						? undefined
						: [trouble(1, 2, "kept"), trouble(0, 2, "bug zero")],
				gates: [gate(1), gate(-1), gate(2, { kind: "task", task: 0 })],
				nextGate: 3,
				edges: [
					{ from: "g1", to: "t1" },
					{ from: "g-1", to: "t2" },
					{ from: "t3", to: "t4" },
					{ from: "t1", to: "t4" },
				],
			};
			const dir = folder({ [TASKS_FILE]: file });
			const { store, refused, migrated } = TaskStore.load(dir);
			expect(store.tasks().map((one) => [one.number, one.title])).toEqual([
				[1, "task 1"],
				[2, "task 2"],
				[4, "task 4"],
			]);
			expect(
				store
					.taskCalled(aTaskNumber(4))
					.escalationAnswers?.map((one) => one.title),
			).toEqual(["kept"]);
			expect(store.escalations().map((one) => one.title)).toEqual(["kept"]);
			expect(store.troubles().map((one) => one.title)).toEqual(
				version === 8 ? [] : ["kept"],
			);
			expect(store.gates().map((one) => one.number)).toEqual([1]);
			expect(store.file.edges).toEqual([
				{ from: nodeIn(store)("g1"), to: nodeIn(store)("t1") },
				{ from: nodeIn(store)("t1"), to: nodeIn(store)("t4") },
			]);
			for (const left of [
				"タスク「zero」（番号 0）",
				"タスク「two again」（番号 2）",
				"タスク「a word」（番号 3）",
				"%4 の、リーダーに届く前の回答「lost」",
				"%4 の回答「kept」の連絡先のエージェント",
				"エスカレーション「minus」（番号 -2）",
				"エスカレーション「no task」（番号 3）",
				"エスカレーション「on the word」（番号 4）",
				...(version === 8 ? [] : ["困りごと「bug zero」（番号 0）"]),
				"ゲート（番号 -1）",
				"ゲート（番号 2）",
				"前後関係（ゲート -1 のあとに %2）",
				"前後関係（%3 のあとに %4）",
			])
				expect(refused?.detail).toContain(left);
			const copy = join(dir, `${TASKS_FILE}.v${String(version)}.migrated`);
			expect(refused?.detail).toContain(copy);
			expect(migrated?.join("\n")).toContain(
				`タスク「zero」 was set aside: its number 0 is not a positive whole number; it is whole in the copy.`,
			);
			expect(JSON.parse(readFileSync(copy, "utf8"))).toEqual(
				JSON.parse(JSON.stringify(file)),
			);
		},
	);

	it.each(BAD)(
		"a counter that says %d goes on after the highest number there is",
		(bad) => {
			const dir = folder({
				[TASKS_FILE]: {
					...v1([task(3)]),
					version: 7,
					nextTask: bad,
					escalations: [
						{
							id: 1,
							title: "about no task",
							question: { markdown: "Which?", at: 5 },
							links: [],
							createdAt: 5,
							origin: "leader",
							kind: "question",
						},
					],
				},
			});
			const { store, refused } = TaskStore.load(dir);
			expect(refused).toBeUndefined();
			expect(store.tasks().map((one) => one.number)).toEqual([3, 4]);
		},
	);

	it.each(BAD)(
		"an escalation of the files before tasks numbered %d is set aside, said, and the rest converted",
		(bad) => {
			const dir = folder({
				"escalations.json": { next: bad, escalations: [asked(bad), asked(2)] },
			});
			const { store, refused, migrated } = TaskStore.load(dir);
			expect(store.tasks().map((one) => one.number)).toEqual([2]);
			expect(refused?.detail).toContain(
				`「question ${String(bad)}」（番号 ${String(bad)}）`,
			);
			expect(refused?.detail).toContain(join(dir, "escalations.json.migrated"));
			expect(migrated?.join("\n")).toContain(
				`「question ${String(bad)}」 was set aside: its number ${String(bad)}`,
			);
			expect(existsSync(join(dir, "escalations.json.migrated"))).toBe(true);
		},
	);

	it("sets aside the second of two escalations of the files before tasks with one number", () => {
		const dir = folder({
			"escalations.json": {
				next: 3,
				escalations: [asked(2), { ...asked(2), title: "again" }],
			},
		});
		const { store, refused } = TaskStore.load(dir);
		expect(store.tasks().map((one) => one.title)).toEqual(["question 2"]);
		expect(refused?.detail).toContain("「again」（番号 2）");
	});

	it("goes on without the files before tasks when together they do not read, and says so", () => {
		const dir = folder({
			"escalations.json": {
				next: 3,
				escalations: [{ ...asked(2), title: "two\nlines" }],
			},
		});
		const { store, refused, migrated } = TaskStore.load(dir);
		expect(store.tasks()).toEqual([]);
		expect(refused?.summary).toContain("escalations.json");
		expect(migrated?.join("\n")).toContain(
			"題は制御文字のない 1 行にしてください",
		);
		expect(existsSync(join(dir, "escalations.json.migrated"))).toBe(true);
	});
});

describe("what is on disk of a record that did not read", () => {
	/** `file` as the tasks file, a picture in each of `folders`. */
	const withFolders = (file: unknown, folders: readonly string[]) => {
		const dir = folder({ [TASKS_FILE]: file });
		for (const one of folders) {
			mkdirSync(join(dir, one), { recursive: true });
			writeFileSync(join(dir, one, "answer-1.png"), "x");
		}
		return dir;
	};
	/** The store read, `act` done, and the first pass's release. */
	const start = (dir: string, act: (store: TaskStore) => void = () => {}) => {
		const { store } = TaskStore.load(dir);
		act(store);
		releaseFolders(dir, store.foldersHeld().holds);
		store.flush();
		return store;
	};
	const escalation = (id: number, on: unknown) => ({
		id,
		taskId: on,
		title: `question ${String(id)}`,
		question: { markdown: "Which?", at: 5 },
		links: [],
		createdAt: 5,
		origin: "leader",
		kind: "question",
	});

	it("is kept when an escalation was set aside, at that start and at every one after", () => {
		const dir = withFolders(
			{
				...v1([
					{ ...task(1), rev: 1 },
					{ ...task(2), rev: 1 },
				]),
				version: 11,
				nextEscalation: 9,
				escalations: [escalation(3, 1.5), escalation(4, 1)],
			},
			["escalations/3", "escalations/4", "tasks/1", "tasks/2"],
		);
		const there = (one: string) => existsSync(join(dir, one, "answer-1.png"));
		expect(
			start(dir)
				.escalations()
				.map((one) => one.number),
		).toEqual([4]);
		expect(there("escalations/3")).toBe(true);
		start(dir, (store) => {
			store.close(idsIn(store).task(2), { what: "完了" }, 10);
		});
		start(dir);
		expect(there("escalations/3")).toBe(true);
		expect(there("escalations/4")).toBe(true);
		expect(there("tasks/1")).toBe(true);
		// Nothing is removed while it is not known what there was, at any start.
		expect(there("tasks/2")).toBe(true);
		expect(TaskStore.load(dir).store.unread()).toEqual([
			{
				shown: "エスカレーション「question 3」（番号 3）",
				file: TASKS_FILE,
				copy: join(dir, `${TASKS_FILE}.v11.migrated`),
				record: escalation(3, 1.5),
			},
		]);
		start(dir, (store) => {
			store.letGoUnread();
		});
		// A task known to be done takes its own with it; what was let go of is
		// not known to be over, and its folder stays.
		expect(there("tasks/2")).toBe(false);
		expect(there("tasks/1")).toBe(true);
		expect(there("escalations/3")).toBe(true);
	});

	it("is kept when the whole file did not read, and nothing made since is given its number", () => {
		const dir = withFolders("{ not json", ["escalations/3", "tasks/2"]);
		start(dir, (store) => {
			const made = store.createTask({ title: "new" }, 10);
			expect(made.number).toBe(3);
			store.close(made.id, { what: "完了" }, 11);
			expect(store.nextNumbers.escalation).toBe(4);
		});
		const again = start(dir);
		expect(again.lost).toBe(true);
		expect(TaskStore.load(dir).refused?.detail).toContain(
			`${join(dir, `${TASKS_FILE}.corrupt`)} に移し`,
		);
		again.letGoUnread();
		again.flush();
		expect(start(dir).lost).toBe(false);
		expect(existsSync(join(dir, "escalations/3/answer-1.png"))).toBe(true);
		expect(existsSync(join(dir, "tasks/2/answer-1.png"))).toBe(true);
	});
});
