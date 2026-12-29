/**
 * A program run for its answer, whoever asked for it gone (`endsWithOwner.ts`):
 * each of DevHub's ways to run one, in a process of its own that then goes.
 */

import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { beforeAll, describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { WATCH } from "./endsWithOwner.js";

const here = dirname(fileURLToPath(import.meta.url));
const scratch = makeTempDir("devhub-ends-with-owner-");
const owner = join(scratch, "owner.mjs");

/** Each way to run a program for its answer, given one that never answers. */
const WAYS = {
	"a bounded command": `runChildHere({
		file: program, args: [], cwd: undefined, env: process.env, stdin: undefined,
		stdoutBytes: 99, stderrBytes: 99, overflow: "truncate", streamOutput: false,
	});`,
	"the login shell, asked for its environment": `void resolveLoginEnvironment({
		enabled: true,
		processEnvironment: { ...process.env, SHELL: program },
	});`,
	"a one-shot question to a CLI": `void runOneShot({
		file: program, args: [], env: process.env, cwd: "/", input: "",
		timeoutMs: 60_000,
	});`,
	"a CLI asked in lines": `spawnLineProcess(
		{ file: program, args: [], env: process.env }, "/",
	);`,
} as const;

/** How the one that asked goes; the last, in the same breath as it asked. */
const GOES = [
	"has quit",
	"was killed",
	"was killed the moment it asked",
] as const;

const helper = join(scratch, "devhub-exec-clean");
const HELPER_SOURCE = join(here, "..", "native", "execClean.c");

beforeAll(async () => {
	execFileSync("cc", ["-O2", "-o", helper, HELPER_SOURCE]);
	const ways = Object.entries(WAYS).map(
		([way, run]) => `${JSON.stringify(way)}: () => { ${run} }`,
	);
	await build({
		stdin: {
			contents: `
				import { runChildHere } from "./childRun.js";
				import { resolveLoginEnvironment } from "../shell/loginEnvironment.js";
				import { runOneShot } from "../orchestrator/oneShot.js";
				import { spawnLineProcess } from "../process/lineProcess.js";
				import { setExecCleanHelper } from "./cleanSpawn.js";
				const [way, program, helper, goes] = process.argv.slice(2);
				setExecCleanHelper(helper);
				({ ${ways.join(",\n")} })[way]();
				if (goes === "was killed the moment it asked")
					process.kill(process.pid, "SIGKILL");
				process.stdin.once("data", () => process.exit(0));
				setInterval(() => undefined, 1_000);
			`,
			resolveDir: here,
			loader: "ts",
		},
		outfile: owner,
		bundle: true,
		format: "esm",
		platform: "node",
		packages: "external",
		logLevel: "silent",
	});
});

describe("what the watcher is told to end", () => {
	it("is a set: one let go that was never held, or held twice, leaves it as it should be", () => {
		const told = [
			"+ 11",
			...Array.from({ length: 30 }, () => "- 99"),
			"+ -12",
			"+ 11",
			"- 11",
			"+ 13",
		];
		const said = execFileSync(
			"/bin/sh",
			["-c", WATCH.replace(/^for time [^]*$/mu, 'printf "%s" "$held"')],
			{ input: `${told.join("\n")}\n`, encoding: "utf8", timeout: 5_000 },
		);
		expect(said.trim().split(/\s+/u)).toEqual(["-12", "13"]);
	});

	it("is killed again while anything of a group is left, a program alone once", () => {
		// `kill` finds the group three times, and then nothing of it.
		const kill = `n=0
kill() { n=$((n + 1)); printf "%s " "$4"; [ "$n" -lt 4 ]; }
`;
		const said = execFileSync("/bin/sh", ["-c", kill + WATCH], {
			input: "+ -12\n+ 13\n",
			encoding: "utf8",
			timeout: 5_000,
		});
		expect(said.trim().split(" ")).toEqual(["-12", "13", "-12", "-12"]);
	});
});

describe("a program run for its answer", () => {
	const cases = Object.keys(WAYS).flatMap((way) =>
		GOES.map((goes) => ({ way, goes })),
	);
	it.each(cases)(
		"is ended with what it started: $way, once DevHub $goes",
		async ({ way, goes }) => {
			const directory = makeTempDir("devhub-never-answers-");
			const program = join(directory, "never");
			// Deaf to all that can be ignored, and to its pipes. Not for ever:
			// what this test finds alive ends by itself all the same.
			writeFileSync(
				program,
				`#!/bin/sh
trap '' TERM HUP INT PIPE
if [ "$1" != child ]; then
  "$0" child &
  : > "${directory}/started"
fi
for second in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25; do sleep 1; done
`,
			);
			chmodSync(program, 0o755);
			const asking = spawn(
				process.execPath,
				[owner, way, program, helper, goes],
				{
					stdio: ["pipe", "ignore", "inherit"],
				},
			);
			const ended = once(asking, "exit");
			// The program and the child it starts, by the path only they have.
			const running = (): string[] =>
				execFileSync("ps", ["-A", "-o", "stat=,pid=,args="], {
					encoding: "utf8",
				})
					.split("\n")
					.filter(
						(line) =>
							line.includes(`${program}`) &&
							!line.includes(owner) &&
							!/^\s*Z/u.test(line),
					);
			try {
				if (goes !== "was killed the moment it asked") {
					await expect
						.poll(() => existsSync(join(directory, "started")), {
							timeout: 15_000,
						})
						.toBe(true);
					expect(running()).not.toEqual([]);
					if (goes === "was killed") asking.kill("SIGKILL");
					else asking.stdin.write("go\n");
				}
				await ended;
				await expect.poll(running, { timeout: 15_000 }).toEqual([]);
			} finally {
				asking.kill("SIGKILL");
			}
		},
		30_000,
	);
});
