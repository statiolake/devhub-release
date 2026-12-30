import { until } from "../../model/waiting.testKit.js";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
	REAP_SCRIPT,
	PROCESS_TREE_SCRIPT,
	treeLines,
	treeProcesses,
} from "./processTree.js";
import { pidRunning } from "../ownedProcess.testKit.js";

const started: ChildProcess[] = [];

/**
 * A SIGKILL to the shell alone leaves its `sleep` running, adopted by init, for
 * the minute: so each sleeper leads its own process group and is stopped with
 * it.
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

describe("a process tree, by pid and start", () => {
	it("reads every process of a tree with when it started", async () => {
		const root = sleeper();
		await until("the sleep under it", () => treeOf(root.pid!).length === 2);
		const tree = treeOf(root.pid!);
		expect(tree.map((one) => one.pid)).toContain(root.pid);
		for (const one of tree) expect(one.start).toMatch(/\S/u);
	});

	it("stops the processes it read, and not one whose start is not the one read", () => {
		const kept = sleeper();
		const stopped = sleeper();
		const [keptRoot] = treeOf(kept.pid!).filter((one) => one.pid === kept.pid);
		const stoppedTree = treeOf(stopped.pid!);
		// The same pid, another start.
		const other = { pid: keptRoot!.pid, start: `${keptRoot!.start}0` };
		execFileSync("/bin/sh", [
			"-c",
			REAP_SCRIPT,
			"reap",
			treeLines([other, ...stoppedTree]),
		]);
		expect(pidRunning(kept.pid!)).toBe(true);
		for (const one of stoppedTree) expect(pidRunning(one.pid)).toBe(false);
	});
});
