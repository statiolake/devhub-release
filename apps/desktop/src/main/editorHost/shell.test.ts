import { describe, expect, it } from "vitest";
import type { ExecRequest, Runtime } from "../runtime/runtime.js";
import { CancellationToken } from "../terminal/ports.js";
import { runShellRequests, shellArgv, ShellJobs } from "./shell.js";

function runtimeWith(exec: (r: ExecRequest) => Promise<unknown>): Runtime {
	return { exec } as unknown as Runtime;
}

describe("the Editor's shell", () => {
	it("hands the command as one argv word, with cwd and stdin", async () => {
		const seen: ExecRequest[] = [];
		const runtime = runtimeWith((r) => {
			seen.push(r);
			return Promise.resolve({
				code: 0,
				signal: null,
				stdout: Buffer.from("out\n"),
				stderr: Buffer.from(""),
			});
		});
		const outcome = await runShellRequests(
			runtime,
			"/ws",
			[{ command: "sort; rm 'x y'", stdin: "b\na\n" }],
			new CancellationToken(),
		);
		expect(outcome).toEqual({
			results: [{ output: "out\n", code: 0, signal: null }],
		});
		expect(seen[0].argv).toEqual(shellArgv("sort; rm 'x y'"));
		expect(seen[0].argv.at(-1)).toBe("sort; rm 'x y'");
		expect(seen[0].cwd).toBe("/ws");
		expect(seen[0].stdin?.toString()).toBe("b\na\n");
	});

	it("a cancelled command answers Interrupted; a failure says why", async () => {
		const jobs = new ShellJobs();
		const token = new CancellationToken();
		const pending = runShellRequests(
			runtimeWith(() => {
				token.cancel();
				return Promise.reject(new Error("cancelled"));
			}),
			"/ws",
			[{ command: "sleep 9" }],
			token,
		);
		expect(await pending).toEqual({ error: "Interrupted" });
		const failed = await runShellRequests(
			runtimeWith(() => Promise.reject(new Error("no ssh"))),
			"/ws",
			[{ command: "x" }],
			new CancellationToken(),
		);
		expect(failed).toEqual({ error: "E: no ssh" });
		jobs.cancel(1, 1);
	});
});
