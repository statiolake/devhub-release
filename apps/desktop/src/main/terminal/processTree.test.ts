/**
 * A tree is read, and stopped, by process: a pid with when it started. A
 * pid alone names whatever process the system gave that number last, so a
 * reap given a tree read before must leave alone a process that is not the
 * one read, even at the same pid.
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
	REAP_SCRIPT,
	PROCESS_TREE_SCRIPT,
	treeLines,
	treeProcesses,
} from "./processTree.js";

const started: ChildProcess[] = [];

/**
 * Each sleeper is the leader of its own process group, and is stopped with
 * the group: a SIGKILL to the shell alone leaves its `sleep` running, adopted
 * by init, for the minute.
 */
afterEach(() => {
	for (const child of started.splice(0)) {
		try {
			process.kill(-child.pid!, "SIGKILL");
		} catch (error) {
			// The group is gone already: the reap in the test stopped it. Its
			// shell may be a zombie this test has yet to reap, which macOS
			// refuses a signal to with EPERM.
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ESRCH" && code !== "EPERM") throw error;
		}
	}
});

function sleeper(): ChildProcess {
	const child = spawn("/bin/sh", ["-c", "sleep 60 & wait"], {
		stdio: "ignore",
		detached: true,
	});
	started.push(child);
	return child;
}

function treeOf(pid: number) {
	return treeProcesses(
		execFileSync("/bin/sh", ["-c", PROCESS_TREE_SCRIPT, "tree", String(pid)], {
			encoding: "utf8",
		}),
	);
}

/** Running, and not a zombie its parent (this test) has yet to reap. */
function running(pid: number): boolean {
	try {
		const state = execFileSync("ps", ["-o", "stat=", "-p", String(pid)], {
			encoding: "utf8",
		}).trim();
		return state !== "" && !state.startsWith("Z");
	} catch {
		return false;
	}
}

async function until(check: () => boolean, what: string): Promise<void> {
	for (let tries = 0; tries < 100; tries += 1) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	throw new Error(`timed out waiting for ${what}`);
}

describe("a process tree, by pid and start", () => {
	it("reads every process of a tree with when it started", async () => {
		const root = sleeper();
		await until(() => treeOf(root.pid!).length === 2, "the sleep under it");
		const tree = treeOf(root.pid!);
		expect(tree.map((one) => one.pid)).toContain(root.pid);
		for (const one of tree) expect(one.start).toMatch(/\S/u);
	});

	it("stops the processes it read, and not one whose start is not the one read", () => {
		const kept = sleeper();
		const stopped = sleeper();
		const [keptRoot] = treeOf(kept.pid!).filter((one) => one.pid === kept.pid);
		const stoppedTree = treeOf(stopped.pid!);
		// The same pid, another start: the process the system could have
		// given that number since the tree was read.
		const other = { pid: keptRoot!.pid, start: `${keptRoot!.start}0` };
		execFileSync("/bin/sh", [
			"-c",
			REAP_SCRIPT,
			"reap",
			treeLines([other, ...stoppedTree]),
		]);
		expect(running(kept.pid!)).toBe(true);
		for (const one of stoppedTree) expect(running(one.pid)).toBe(false);
	});
});
