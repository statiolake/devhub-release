/** What a program run to its end is answered as, and what is said of one that has no end. */

import { describe, expect, it } from "vitest";

import { CancellationToken } from "./ports.js";
import { type ProgramFailure, programOutput, runToEnd } from "./programRun.js";

const env = { PATH: process.env.PATH };

function shell(
	script: string,
	more: { timeoutMs?: number; stdin?: string; cancel?: CancellationToken } = {},
) {
	return runToEnd({
		file: "/bin/sh",
		args: ["-c", script],
		env,
		timeoutMs: 20_000,
		...more,
	});
}

async function failureOf(run: Promise<unknown>): Promise<ProgramFailure> {
	return run.then(
		() => {
			throw new Error("it ended");
		},
		(failure: unknown) => failure as ProgramFailure,
	);
}

describe("a program run to its end", () => {
	it("is its exit and both its streams, a refusal of its own included", async () => {
		const ended = await shell("cat; echo why >&2; exit 3", { stdin: "asked" });
		expect(ended.code).toBe(3);
		expect(ended.stdout.toString()).toBe("asked");
		expect(ended.stderr.toString()).toBe("why\n");
	});

	it("is stopped at its limit, with what it started, and says so by name, never what it printed", async () => {
		const began = Date.now();
		const failure = await failureOf(
			shell("echo gho_example; sleep 30 & sleep 30", { timeoutMs: 300 }),
		);
		expect(Date.now() - began).toBeLessThan(10_000);
		expect(failure.end).toBe("timed-out");
		expect(failure).toMatchObject({
			message: "sh did not end within 0.3 s and was stopped",
			shown: "sh が 0.3 秒以内に終わらなかったため、止めました。",
		});
	});

	it("is called what it is, where its file is named otherwise", async () => {
		const failure = await failureOf(
			runToEnd({
				file: "/bin/sh",
				name: "npm",
				args: ["-c", "sleep 30"],
				env,
				timeoutMs: 100,
			}),
		);
		expect(failure.shown).toBe(
			"npm が 0.1 秒以内に終わらなかったため、止めました。",
		);
	});

	it("is `missing` when it is not there", async () => {
		const failure = await failureOf(
			runToEnd({ file: "no-such-program", args: [], env, timeoutMs: 20_000 }),
		);
		expect(failure.end).toBe("missing");
	});

	it("is stopped as soon as nobody waits for it", async () => {
		const cancel = new CancellationToken();
		const run = failureOf(shell("sleep 30", { cancel }));
		cancel.cancel();
		expect((await run).end).toBe("cancelled");
	});
});

describe("what a program printed", () => {
	const run = (script: string) =>
		programOutput({
			file: "/bin/sh",
			args: ["-c", script],
			env,
			timeoutMs: 20_000,
		});

	it("is its stdout when it ended well", async () => {
		expect(await run("echo out; echo aside >&2")).toBe("out\n");
	});

	it("is a failure with its own reason when it did not", async () => {
		const failure = await failureOf(run("echo 'error: no' >&2; exit 2"));
		expect(failure.end).toBe("failed");
		expect(failure.shown).toBe(
			"sh が失敗しました（終了コード 2: error: no）。",
		);
	});
});
