/**
 * The task store as DevHub quits (`TaskStore.writeThrough`): a change is
 * written `TASKS_WRITE_DELAY_MS` after it is made, on a timer that does not
 * hold the process, so a change answered just before the exit was not
 * written. Once the Orchestrator is disposed every change is written as it
 * is made.
 */

import {
	appendFileSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keepAside, setAside } from "../storage/jsonFile.js";
import {
	flushUnwrittenFiles,
	onUnwrittenFiles,
} from "../storage/unwrittenFiles.js";
import { TaskStore } from "./taskStore.js";
import { TASKS_FILE } from "../../model/tasksFile.js";
import type { TaskStoreIo } from "./tasksOnDisk.js";

const dirs: string[] = [];
afterEach(() => {
	onUnwrittenFiles(() => undefined);
	flushUnwrittenFiles(() => undefined);
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A store on disk whose delayed writes wait in `later` until run. */
function store(disk: { full: boolean } = { full: false }) {
	const dir = mkdtempSync(join(tmpdir(), "devhub-tasks-quit-"));
	dirs.push(dir);
	const later: (() => void)[] = [];
	const io: TaskStoreIo = {
		exists: existsSync,
		names: () => [],
		read: (path) => readFileSync(path, "utf8"),
		write: (path, text) => {
			if (disk.full) throw new Error("ENOSPC: no space left on device");
			writeFileSync(path, text);
		},
		append: (path, text) => {
			appendFileSync(path, text);
		},
		keepAside,
		setAside,
		later: (write) => later.push(write),
	};
	const written = () =>
		existsSync(join(dir, TASKS_FILE))
			? TaskStore.load(dir)
					.store.tasks()
					.map((task) => task.title)
			: [];
	return { ...TaskStore.load(dir, io), later, written };
}

describe("a write that fails", () => {
	it("is told, throws at nobody, and what waited is written by the next change's or the last one", () => {
		const disk = { full: true };
		const said: string[][] = [];
		onUnwrittenFiles((files) =>
			said.push([...files.values()].map((one) => one.reason)),
		);
		const { store: tasks, later, written } = store(disk);
		tasks.createTask({ title: "A" }, 1);
		later.splice(0).forEach((write) => write());
		expect(said).toEqual([["ENOSPC: no space left on device"]]);
		expect(written()).toEqual([]);
		// The next change has a write of its own to come.
		tasks.createTask({ title: "B" }, 2);
		expect(later).toHaveLength(1);
		tasks.writeNow();
		expect(written()).toEqual([]);
		disk.full = false;
		flushUnwrittenFiles();
		expect(written()).toEqual(["A", "B"]);
	});
});

describe("the task store as DevHub quits", () => {
	it("holds a change for its delayed write while DevHub runs", () => {
		const { store: tasks, later, written } = store();
		tasks.createTask({ title: "A" }, 1);
		expect(written()).toEqual([]);
		expect(later).toHaveLength(1);
	});

	it("writes the waiting change at once, and every change after as it is made", () => {
		const { store: tasks, later, written } = store();
		tasks.createTask({ title: "A" }, 1);
		tasks.writeThrough();
		expect(written()).toEqual(["A"]);
		tasks.createTask({ title: "B" }, 2);
		expect(written()).toEqual(["A", "B"]);
		// The delayed write still to come finds nothing left to write.
		for (const write of later) write();
		expect(written()).toEqual(["A", "B"]);
	});
});
