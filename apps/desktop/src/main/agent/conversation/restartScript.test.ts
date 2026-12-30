/** `RESTART_SCRIPT` and `ENDING_SCRIPT` on this machine's `sh`. */

import { identify, isRunning } from "../../ownedProcess.testKit.js";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { argvWords, ENDING_SCRIPT, RESTART_SCRIPT } from "./hostScript.js";
import { PROCESS_START } from "../../terminal/processTree.js";
import { makeTempDir } from "../../../model/temp.testKit.js";

const cleanups: (() => void)[] = [];

function startOf(pid: number): string {
	const said = spawnSync(
		"/bin/sh",
		["-c", `${PROCESS_START}\nstarted "$1"`, "start", String(pid)],
		{ encoding: "utf8" },
	).stdout.trim();
	expect(said).not.toBe("");
	return said;
}

function scratch(prefix: string): string {
	const directory = makeTempDir(prefix);
	cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
	return directory;
}

function sleeper() {
	const process = spawn("sleep", ["30"], { stdio: "ignore" });
	cleanups.push(() => process.kill("SIGKILL"));
	return process;
}

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("RESTART_SCRIPT", () => {
	it("leaves `again` and its mark 0600 under a loose umask, never a leftover's mode", () => {
		const directory = scratch("restart-");
		const cli = sleeper();
		const host = sleeper();
		writeFileSync(join(directory, "pid"), `${String(host.pid)}\n`);
		writeFileSync(join(directory, "pid.start"), `${startOf(host.pid ?? 0)}\n`);
		writeFileSync(join(directory, "cli"), `${String(cli.pid)}\n`);
		writeFileSync(join(directory, "cli.start"), `${startOf(cli.pid ?? 0)}\n`);
		writeFileSync(join(directory, "version"), "4\n");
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

	it("stops no process that has the CLI's pid since the CLI ended", () => {
		const directory = scratch("restart-");
		const host = sleeper();
		const other = sleeper();
		const owned = identify(other.pid ?? 0);
		writeFileSync(join(directory, "pid"), `${String(host.pid)}\n`);
		writeFileSync(join(directory, "pid.start"), `${startOf(host.pid ?? 0)}\n`);
		// The pid the CLI had, which is another process's now.
		writeFileSync(join(directory, "cli"), `${String(other.pid)}\n`);
		writeFileSync(join(directory, "cli.start"), "an earlier start\n");
		writeFileSync(join(directory, "version"), "4\n");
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
		expect(isRunning(owned)).toBe(true);
	});
});

describe("ENDING_SCRIPT", () => {
	it("reads a host whose pid another process has since as vanished, not running", () => {
		const directory = scratch("ending-");
		const other = sleeper();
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
