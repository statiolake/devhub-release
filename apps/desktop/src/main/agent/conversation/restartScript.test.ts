/**
 * `RESTART_SCRIPT` on this machine's `sh`: what it leaves for the host to
 * start the CLI again with is the person's own, whatever the umask it runs
 * under and whatever an earlier restart left.
 */

import { spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { argvWords, ENDING_SCRIPT, RESTART_SCRIPT } from "./hostScript.js";
import { PROCESS_START } from "../../terminal/processTree.js";

/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../.spike/", import.meta.url),
);

const cleanups: (() => void)[] = [];

/** When the process at `pid` started, as the host records it (`PROCESS_START`). */
function startOf(pid: number): string {
	const said = spawnSync(
		"/bin/sh",
		["-c", `${PROCESS_START}\nstarted "$1"`, "start", String(pid)],
		{ encoding: "utf8" },
	).stdout.trim();
	expect(said).not.toBe("");
	return said;
}

/** A process that is somebody else's, whatever pid it was given. */
function stranger() {
	const process = spawn("sleep", ["30"], { stdio: "ignore" });
	cleanups.push(() => process.kill("SIGKILL"));
	return process;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("RESTART_SCRIPT", () => {
	it("leaves `again` and its mark 0600 under a loose umask, never a leftover's mode", () => {
		const directory = mkdtempSync(join(SCRATCH_ROOT, "restart-"));
		cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
		// The CLI the host runs: a process of its own to be stopped.
		const cli = spawn("sleep", ["30"], { stdio: "ignore" });
		cleanups.push(() => cli.kill("SIGKILL"));
		// The host: alive, and the test's own, as it is for the DevHub asking.
		const host = spawn("sleep", ["30"], { stdio: "ignore" });
		cleanups.push(() => host.kill("SIGKILL"));
		writeFileSync(join(directory, "pid"), `${String(host.pid)}\n`);
		writeFileSync(join(directory, "pid.start"), `${startOf(host.pid ?? 0)}\n`);
		writeFileSync(join(directory, "cli"), `${String(cli.pid)}\n`);
		writeFileSync(join(directory, "cli.start"), `${startOf(cli.pid ?? 0)}\n`);
		writeFileSync(join(directory, "version"), "3\n");
		// What a restart that failed half-way left, readable by anyone.
		for (const name of ["again.new", "again.mark"]) {
			writeFileSync(join(directory, name), "stale\n");
			chmodSync(join(directory, name), 0o644);
		}
		const words = argvWords(["claude", "--resume", "s"]);
		const result = spawnSync(
			"/bin/sh",
			["-c", `umask 022; ${RESTART_SCRIPT}`, "restart", directory],
			{ input: `${words}a mark\n`, encoding: "utf8", timeout: 20_000 },
		);
		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		for (const name of ["again", "again.mark"])
			expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
	});

	/**
	 * The CLI ended, and the system has since given its pid to another
	 * process — anyone's, on the person's machine or their host. That one is
	 * not the CLI, and a restart stops nothing: the pid is the CLI only while
	 * the process at it started when the CLI did (`cli.start`).
	 */
	it("stops no process that has the CLI's pid since the CLI ended", () => {
		const directory = mkdtempSync(join(SCRATCH_ROOT, "restart-"));
		cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
		const host = spawn("sleep", ["30"], { stdio: "ignore" });
		cleanups.push(() => host.kill("SIGKILL"));
		const other = stranger();
		writeFileSync(join(directory, "pid"), `${String(host.pid)}\n`);
		writeFileSync(join(directory, "pid.start"), `${startOf(host.pid ?? 0)}\n`);
		// The pid the CLI had, which is the other process's now; the CLI
		// itself started at another time.
		writeFileSync(join(directory, "cli"), `${String(other.pid)}\n`);
		writeFileSync(join(directory, "cli.start"), "an earlier start\n");
		writeFileSync(join(directory, "version"), "3\n");
		const result = spawnSync(
			"/bin/sh",
			["-c", RESTART_SCRIPT, "restart", directory],
			{
				input: `${argvWords(["claude"])}a mark\n`,
				encoding: "utf8",
				timeout: 20_000,
			},
		);
		expect(result.stderr).toContain(
			"has ended, so there is no CLI to start again",
		);
		expect(result.status).toBe(1);
		expect(alive(other.pid ?? 0)).toBe(true);
	});
});

describe("ENDING_SCRIPT", () => {
	/** The host's pid, given to another process since: the host is gone. */
	it("reads a host whose pid another process has since as vanished, not running", () => {
		const directory = mkdtempSync(join(SCRATCH_ROOT, "ending-"));
		cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
		const other = stranger();
		writeFileSync(join(directory, "pid"), `${String(other.pid)}\n`);
		writeFileSync(join(directory, "pid.start"), "an earlier start\n");
		const result = spawnSync(
			"/bin/sh",
			["-c", ENDING_SCRIPT, "ending", directory],
			{ encoding: "utf8", timeout: 20_000 },
		);
		expect(result.stdout.split("\n")[0]).toBe("vanished");
	});
});
