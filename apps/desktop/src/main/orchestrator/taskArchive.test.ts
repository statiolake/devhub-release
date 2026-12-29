import { aCleanupHold } from "../../model/tasks.testKit.js";
import { sessionId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import {
	troubleId,
	taskId,
	type TroubleId,
} from "../../model/orchestrationIds.js";
import { agentAs } from "../../model/agents.testKit.js";
import {
	appendFileSync,
	existsSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import type { TaskStoreIo } from "./tasksOnDisk.js";
import {
	tasksFromJson,
	tasksJson,
} from "../../model/tasksStorage/current/file.js";
import { causeCondition } from "../../model/wait.js";
import { ARCHIVE_FILE } from "../../model/archive.js";
import { readArchive } from "../../model/tasksStorage/archive.js";
import { onTasks, HANDLED_TROUBLES_KEPT } from "../../model/troubles.js";
import { folder } from "./taskStore.testKit.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

const place = () => ({ machine: THIS_MACHINE, folder: "/projects/app_12" });

describe("the archive: what leaves the tasks file is kept apart, read only", () => {
	/** A store on disk that counts each read of the archive. */
	const onDisk = (dir: string) => {
		const reads: string[] = [];
		const order: string[] = [];
		const io: TaskStoreIo = {
			exists: existsSync,
			names: () => [],
			read: (path) => {
				reads.push(path);
				return readFileSync(path, "utf8");
			},
			write: (path, text) => {
				order.push(path);
				writeFileSync(path, text);
			},
			append: (path, text) => {
				order.push(path);
				appendFileSync(path, text);
			},
			keepAside: () => {
				throw new Error("nothing is kept aside");
			},
			setAside: () => {
				throw new Error("nothing is set aside");
			},
		};
		return { ...TaskStore.load(dir, io), reads, order };
	};

	it("appends a task done or dropped, before the tasks file is written; the tasks file never holds it again, and nothing reads the archive until it is asked for", () => {
		const dir = folder();
		const { store, reads, order } = onDisk(dir);
		const done = store.createTask({ title: "移行" }, 1);
		const dropped = store.createTask({ title: "やめた" }, 2);
		store.setEnding(done.id, () =>
			aCleanupHold({ what: "完了", why: "マスターの「完了」", at: 50 }),
		);
		order.length = 0;
		store.close(done.id, { what: "完了" }, 100);
		store.close(dropped.id, { what: "外す" }, 200);
		const archive = join(dir, ARCHIVE_FILE);
		expect(order[0]).toBe(archive);
		expect(order).toContain(join(dir, TASKS_FILE));
		const read = readArchive(readFileSync(archive, "utf8"));
		expect(read.unread).toBe(0);
		expect([...read.records.values()]).toMatchObject([
			{
				kind: "task",
				id: done.id,
				title: "移行",
				what: "完了",
				at: 100,
				why: "マスターの「完了」",
			},
			{ kind: "task", id: dropped.id, title: "やめた", what: "外す" },
		]);
		expect(store.tasks()).toEqual([]);
		// Writing it and every change since never read it.
		expect(reads.filter((one) => one === archive)).toEqual([]);
		// A lookup does, once, and finds it; a restart's store too.
		expect(store.closed({ kind: "task", id: done.id })).toMatchObject({
			title: "移行",
			what: "完了",
		});
		expect(store.closed({ kind: "task", id: dropped.id })).toMatchObject({
			what: "外す",
		});
		expect(reads.filter((one) => one === archive)).toHaveLength(1);
		const again = TaskStore.load(dir).store;
		expect(again.closed({ kind: "task", id: done.id })).toMatchObject({
			title: "移行",
		});
		// A number is never given again.
		expect(again.createTask({ title: "次" }, 300).id).toBe(dropped.id + 1);
	});

	it("knows the folders a task's agents ran in, also once it is closed and after a restart", () => {
		const dir = folder();
		const { store } = onDisk(dir);
		const task = store.createTask({ title: "移行" }, 1);
		store.bind(task.id, { agentId: anAgentId("a"), name: "worker" }, 2);
		const seen = agentAs({
			id: anAgentId("a"),
			name: "worker",
			named: false,
			kind: "codex",
		});
		store.observe([seen], place, 3, new Set([anAgentId("a")]));
		expect(
			store.agentRanIn({ machine: THIS_MACHINE, root: "/projects/app_12" }),
		).toBe(true);
		store.close(task.id, { what: "完了" }, 100);
		expect(store.tasks()).toEqual([]);
		for (const one of [store, TaskStore.load(dir).store]) {
			expect(
				one.agentRanIn({ machine: THIS_MACHINE, root: "/projects/app_12" }),
			).toBe(true);
			expect(
				one.agentRanIn({
					machine: machineOfHost("build-host"),
					root: "/projects/app_12",
				}),
			).toBe(false);
			expect(
				one.agentRanIn({ machine: THIS_MACHINE, root: "/projects/app" }),
			).toBe(false);
		}
	});

	it("knows the ids an agent ran under before a resume of its conversation, also once its task is closed and after a restart", () => {
		const dir = folder();
		const { store } = onDisk(dir);
		const task = store.createTask({ title: "移行" }, 1);
		store.bind(task.id, { agentId: anAgentId("a"), name: "worker" }, 2);
		const seen = agentAs({
			id: anAgentId("a"),
			name: "worker",
			named: false,
			kind: "codex",
			session: sessionId("s1"),
		});
		store.observe([seen], place, 3, new Set([anAgentId("a")]));
		store.observe([], place, 4, new Set());
		// `agent resume` puts the new id in its place before the start asks.
		store.succeed(
			task.id,
			anAgentId("a"),
			{ agentId: anAgentId("b"), name: "worker" },
			5,
		);
		expect(store.earlierRuns(anAgentId("b"), sessionId("s1"))).toEqual(["a"]);
		store.close(task.id, { what: "完了" }, 100);
		for (const one of [store, TaskStore.load(dir).store]) {
			expect(one.earlierRuns(anAgentId("c"), sessionId("s1"))).toEqual([
				"a",
				"b",
			]);
			expect(one.earlierRuns(anAgentId("c"), sessionId("s2"))).toEqual([]);
		}
	});

	it("refuses a write that names a closed task with what it was: read only, nothing changed, where its record is", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "移行" }, 1);
		store.close(task.id, { what: "完了", note: "済んだ" }, 100);
		expect(() => store.edit(task.id, { title: "x" }, 200)).toThrow(
			`%${String(task.id)} 「移行」: ${new Date(100).toISOString()} に 完了 で閉じました (済んだ)。閉じたものは読むだけで、何も変えていません (記録: 'task show ${String(task.id)}')。続きの作業は新しいタスクにしてください: 'task new'。`,
		);
		// One that never was is still none.
		expect(() => store.requireTask(taskId(task.id + 1))).toThrow(
			/%2 はありません/u,
		);
	});

	it("keeps a handled trouble let go past the kept ones, and a write naming it is refused with what it was", () => {
		const store = TaskStore.inMemory();
		const task = store.createTask({ title: "A" }, 1);
		const ids: TroubleId[] = [];
		for (let n = 0; n <= HANDLED_TROUBLES_KEPT; n += 1) {
			const one = store.raiseTrouble(
				{
					taskId: task.id,
					blocking: true,
					origin: "devhub",
					title: `壊れた ${String(n)}`,
					markdown: "x",
				},
				10 + n,
			);
			store.setTrouble(one.id, (was) => ({
				...was,
				handled: { at: 100 + n, how: "close" },
			}));
			ids.push(one.id);
		}
		expect(store.trouble(ids[0]!)).toBeUndefined();
		expect(store.closed({ kind: "trouble", id: ids[0]! })).toMatchObject({
			title: "壊れた 0",
			handled: "close",
			at: 100,
		});
		expect(() => store.requireTrouble(ids[0]!)).toThrow(
			/trouble 1 「壊れた 0」 \(%1\): .* に close で閉じました/u,
		);
		expect(() => store.requireTrouble(troubleId(999))).toThrow(
			"trouble 999 はありません。",
		);
	});

	it("keeps a report on several tasks on those still open, and closes it with the last", () => {
		const store = TaskStore.inMemory();
		const ids = ["A", "B", "C"].map(
			(title) => store.createTask({ title }, 1).id,
		);
		const report = store.raiseTrouble(
			{
				taskId: ids[0]!,
				tasks: ids,
				blocking: true,
				origin: "devhub",
				title: "GitHub を読めない",
				markdown: "x",
				condition: causeCondition({ kind: "github" }),
			},
			10,
		);
		for (const id of ids)
			expect(store.troublesOf(id).map((one) => one.id)).toEqual([report.id]);
		store.close(ids[0]!, { what: "外す" }, 20);
		expect(store.trouble(report.id)).toMatchObject({
			taskId: ids[1],
			tasks: [ids[1], ids[2]],
		});
		expect(store.trouble(report.id)?.handled).toBeUndefined();
		// As it is written, it is read back.
		expect(
			tasksFromJson(JSON.parse(JSON.stringify(tasksJson(store.file)))).troubles,
		).toEqual(store.troubles());
		// One that rests keeps it open; it is over with the last of them all.
		store.setTrouble(report.id, (one) => onTasks(one, [ids[1]!], [ids[2]!])!);
		store.close(ids[1]!, { what: "外す" }, 30);
		expect(store.trouble(report.id)).toMatchObject({
			taskId: ids[2],
			tasks: [],
			resting: [ids[2]],
		});
		expect(store.trouble(report.id)?.handled).toBeUndefined();
		store.close(ids[2]!, { what: "外す" }, 40);
		expect(store.trouble(report.id)?.handled?.how).toBe("over");
		expect(store.tasks()).toEqual([]);
	});

	it("puts nothing in the archive for a transaction that threw: what left came back", () => {
		const archive: string[] = [];
		const store = TaskStore.inMemory(undefined, archive);
		const task = store.createTask({ title: "A" }, 1);
		expect(() =>
			store.transaction(() => {
				store.close(task.id, { what: "完了" }, 10);
				throw new Error("no");
			}),
		).toThrow("no");
		expect(store.task(task.id)).toBeDefined();
		expect(store.closed({ kind: "task", id: task.id })).toBeUndefined();
		expect(archive).toEqual([]);
		store.close(task.id, { what: "完了" }, 20);
		expect(readArchive(archive.join("")).records.size).toBe(1);
	});

	it("names a closed bug report of the archive a trouble once, with the tasks file's conversion from version 10", () => {
		const dir = folder();
		const { store } = TaskStore.load(dir);
		store.createTask({ title: "A" }, 1);
		const raw = JSON.parse(JSON.stringify(tasksJson(store.file))) as Record<
			string,
			unknown
		>;
		writeFileSync(
			join(dir, TASKS_FILE),
			JSON.stringify({ ...raw, version: 10 }),
		);
		const bug = {
			kind: "bug",
			id: 4,
			taskId: 1,
			title: "CI が長い",
			at: 3,
			handled: "close",
			record: {},
		};
		writeFileSync(join(dir, ARCHIVE_FILE), `${JSON.stringify(bug)}\n`);
		const loaded = TaskStore.load(dir);
		expect(loaded.migrated?.join(" ")).toContain("converted to version 11");
		expect(
			JSON.parse(readFileSync(join(dir, ARCHIVE_FILE), "utf8").trim()),
		).toEqual({ ...bug, kind: "trouble" });
		expect(
			loaded.store.closed({ kind: "trouble", id: troubleId(4) }),
		).toMatchObject({
			title: "CI が長い",
		});
	});

	it("counts the lines that do not read, and says so where a lookup finds nothing", () => {
		const dir = folder({ [ARCHIVE_FILE]: "not json\n" });
		const { store } = TaskStore.load(dir);
		const task = store.createTask({ title: "A" }, 1);
		// Gone from the tasks file with no record (as before there was an archive).
		const raw = JSON.parse(JSON.stringify(tasksJson(store.file))) as {
			tasks: unknown[];
		};
		raw.tasks = [];
		writeFileSync(join(dir, TASKS_FILE), JSON.stringify(raw));
		const again = TaskStore.load(dir).store;
		expect(again.closed({ kind: "task", id: task.id })).toBeUndefined();
		expect(() => again.requireTask(task.id)).toThrow(
			/は閉じていて、アーカイブにありません \(アーカイブの 1 行が読めません\)/u,
		);
	});
});
