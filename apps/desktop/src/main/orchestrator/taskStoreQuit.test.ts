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
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TASKS_FILE, TaskStore, type TaskStoreIo } from "./taskStore.js";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/** A store on disk whose delayed writes wait in `later` until run. */
function store() {
	const dir = mkdtempSync(join(tmpdir(), "devhub-tasks-quit-"));
	dirs.push(dir);
	const later: (() => void)[] = [];
	const io: TaskStoreIo = {
		exists: existsSync,
		read: (path) => readFileSync(path, "utf8"),
		write: (path, text) => {
			writeFileSync(path, text);
		},
		append: (path, text) => {
			appendFileSync(path, text);
		},
		moveAside: renameSync,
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
