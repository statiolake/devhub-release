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

import { argvWords, RESTART_SCRIPT } from "./hostScript.js";

/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../.spike/", import.meta.url),
);

const cleanups: (() => void)[] = [];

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
		writeFileSync(join(directory, "cli"), `${String(cli.pid)}\n`);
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
});
