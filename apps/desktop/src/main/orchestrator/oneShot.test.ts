/**
 * The one-shot runner against fake CLIs: Node itself, running a script that
 * behaves as the case needs.
 */

import { describe, expect, it } from "vitest";
import { runOneShot, type OneShotRun } from "./oneShot.js";

const fake = (script: string, timeoutMs = 10_000, input = ""): OneShotRun => ({
	file: process.execPath,
	args: ["-e", script],
	env: { PATH: process.env["PATH"] ?? "" },
	cwd: process.cwd(),
	input,
	timeoutMs,
});

describe("runOneShot", () => {
	it("hands the question on stdin and gives back stdout, stderr and the exit", async () => {
		const exit = await runOneShot(
			fake(
				`let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{process.stdout.write("got:"+s);process.stderr.write("note");process.exit(3)})`,
				10_000,
				"the question",
			),
		);
		expect(exit).toEqual({
			stdout: "got:the question",
			stderr: "note",
			code: 3,
			signal: null,
		});
	});

	it("stops a run that outlasts its deadline, saying so with its last words", async () => {
		await expect(
			runOneShot(
				fake(
					`process.stderr.write("still thinking");setInterval(()=>{},1000)`,
					500,
				),
			),
		).rejects.toThrow(/did not answer within 0.5 s: still thinking/u);
	});

	it("ends a timed-out run even when a process it started holds its output open", async () => {
		// The grandchild keeps stdout after its parent is stopped, so the
		// pipes never close; it goes by itself a little later.
		const script = `require("child_process").spawn(process.execPath,["-e","setTimeout(()=>{},9000)"],{stdio:"inherit"});setInterval(()=>{},1000)`;
		await expect(runOneShot(fake(script, 300))).rejects.toThrow(
			/did not answer within 0.3 s/u,
		);
	}, 15_000);

	it("says a program that cannot be started", async () => {
		await expect(
			runOneShot({ ...fake(""), file: "/nonexistent/devhub-fake-cli" }),
		).rejects.toThrow(/could not be started/u);
	});

	it("passes the environment it is given and no other", async () => {
		const exit = await runOneShot({
			...fake(
				`process.stdout.write(String(process.env.ONE_SHOT_X)+"|"+String(process.env.HOME_NOT_GIVEN))`,
			),
			env: { PATH: process.env["PATH"] ?? "", ONE_SHOT_X: "y" },
		});
		expect(exit.stdout).toBe("y|undefined");
	});
});
