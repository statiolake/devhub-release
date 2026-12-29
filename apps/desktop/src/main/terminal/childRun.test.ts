/**
 * A child that does not read all of its input, run here.
 *
 * A mebibyte is far more than a pipe holds, so the write is certain to meet
 * a reader that has gone: the EPIPE always arrives, and what is checked is
 * which answer it becomes.
 */

import { describe, expect, it } from "vitest";

import { runChildHere, type ChildOutcome } from "./childRun.js";

function run(
	script: string,
	stdin = new Uint8Array(1024 * 1024),
): Promise<ChildOutcome> {
	return runChildHere({
		file: "/bin/sh",
		args: ["-c", script],
		cwd: undefined,
		env: { PATH: process.env.PATH },
		stdin,
		stdoutBytes: 4096,
		stderrBytes: 4096,
		overflow: "truncate",
		streamOutput: false,
	}).outcome;
}

describe("a child that leaves its input unread", () => {
	it("and refuses, answers with its own status and stderr", async () => {
		const outcome = await run("echo 'the host has ended' >&2; exit 4");
		expect(outcome).toMatchObject({ kind: "closed", code: 4, signal: null });
		expect(
			Buffer.from((outcome as { stderr: Uint8Array }).stderr).toString(),
		).toBe("the host has ended\n");
	});

	it("and calls it a success, is a failure to take its input", async () => {
		const outcome = await run("exit 0");
		expect(outcome).toMatchObject({
			kind: "stdin-error",
			error: { code: "EPIPE" },
		});
	});

	it("that reads it all is simply closed", async () => {
		const outcome = await run("cat >/dev/null");
		expect(outcome).toMatchObject({ kind: "closed", code: 0 });
	});
});

describe("a child given input of no bytes", () => {
	it("that closed its input before reading has left nothing unread: simply closed", async () => {
		const outcome = await run("exec 0<&-; sleep 0.1", new Uint8Array(0));
		expect(outcome).toMatchObject({ kind: "closed", code: 0, signal: null });
	});
});

describe("a child that writes more than is kept", () => {
	const written = (overflow: "truncate" | "fail", script: string) =>
		runChildHere({
			file: "/bin/sh",
			args: ["-c", script],
			cwd: undefined,
			env: { PATH: process.env.PATH },
			stdin: undefined,
			stdoutBytes: 4,
			stderrBytes: 4,
			overflow,
			streamOutput: false,
		}).outcome;
	const ofBoth = (outcome: ChildOutcome) =>
		outcome.kind === "closed"
			? [outcome.stdout, outcome.stderr].map((one) =>
					Buffer.from(one).toString(),
				)
			: outcome.kind;

	it("is refused where its answer is read whole, and its stderr keeps the end, which says why", async () => {
		expect(ofBoth(await written("fail", "printf 12345"))).toBe("overflow");
		expect(
			ofBoth(
				await written(
					"fail",
					"printf 1234; printf abc >&2; sleep 0.1; printf defg >&2; exit 1",
				),
			),
		).toEqual(["1234", "defg"]);
	});

	it("keeps the start of each stream where a cut answer will do", async () => {
		expect(
			ofBoth(await written("truncate", "printf 12345; printf abcdef >&2")),
		).toEqual(["1234", "abcd"]);
	});
});

describe("a child's output as it comes", () => {
	it("says which stream each piece came on", async () => {
		const heard: string[] = [];
		await runChildHere(
			{
				file: "/bin/sh",
				args: ["-c", "printf out; sleep 0.1; printf err >&2"],
				cwd: undefined,
				env: { PATH: process.env.PATH },
				stdin: undefined,
				stdoutBytes: 4096,
				stderrBytes: 4096,
				overflow: "truncate",
				streamOutput: true,
			},
			(chunk, stream) => {
				heard.push(`${stream}:${Buffer.from(chunk).toString()}`);
			},
		).outcome;
		expect(heard).toEqual(["stdout:out", "stderr:err"]);
	});
});
