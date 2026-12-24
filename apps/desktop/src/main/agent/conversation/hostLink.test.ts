/** The host and its link (`hostLink.suite.ts`), on this machine. */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LocalRuntime } from "../../runtime/local.js";
import { charterFor } from "../../orchestrator/orchestratorCharter.js";
import { devhubLine } from "./devhubLines.js";
import {
	ENDING_SCRIPT,
	OVER_SCRIPT,
	STREAM_NAME,
	STREAM_SCRIPT,
	argvWords,
} from "./hostScript.js";
import { argvRead } from "./fakeHost.testKit.js";
import { LINK_COMMAND } from "./hostLink.js";
import { AWKWARD_WORDS, describeHostLink } from "./hostLink.suite.js";

describe("an argv as the host is given it", () => {
	it("carries the Orchestrator's charter, and every word, whole", () => {
		expect(charterFor("fork", "devhub")).toContain("\n");
		const words = argvWords(AWKWARD_WORDS);
		expect(argvRead(`${String(AWKWARD_WORDS.length)}\n${words}`)).toEqual({
			argv: AWKWARD_WORDS,
			rest: "",
		});
		expect(argvWords(["claude", "-p"])).toBe("0\nclaude\n0\n-p\n");
		expect(argvWords(["a\nb\n"])).toBe("2\na\nb\n\n");
	});

	it("refuses a NUL, which no argv can hold", () => {
		expect(() => argvWords(["a\0b"])).toThrow("NUL");
	});
});

describe("the ending of a host", () => {
	it("is the exit the host wrote as it ended between the two looks, not a vanishing", () => {
		const root = mkdtempSync(
			join(
				fileURLToPath(new URL("../../../../../../.spike/", import.meta.url)),
				"devhub-ending-",
			),
		);
		try {
			const directory = join(root, "state");
			const shims = join(root, "bin");
			mkdirSync(directory);
			mkdirSync(shims);
			// A host that is gone: a process that has already been waited for.
			const gone = spawnSync("/bin/sh", ["-c", ":"]).pid;
			writeFileSync(join(directory, "pid"), `${String(gone)}\n`);
			// The host's last act, `exit`, lands just as its pid is read: after
			// the first look for it and before the check that the host is alive.
			writeFileSync(
				join(shims, "cat"),
				`#!/bin/sh\ncase $1 in */pid) printf '3\\n' >"\${1%/pid}/exit" ;; esac\nPATH=${process.env.PATH ?? ""} exec cat "$@"\n`,
			);
			chmodSync(join(shims, "cat"), 0o755);
			const verdict = execFileSync(
				"/bin/sh",
				["-c", ENDING_SCRIPT, "devhub-agent-ending", directory],
				{
					encoding: "utf8",
					env: { ...process.env, PATH: `${shims}:${process.env.PATH ?? ""}` },
				},
			);
			expect(verdict.split("\n")[0]).toBe("exit 3");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("saying that a host is over", () => {
	it.each([
		["known", "gone", `${devhubLine({ type: "devhub_over" })}\n`],
		["running", "alive", '{"before":"it"}\n'],
	])("reads its line when the answer is %s", (answer, host, journal) => {
		const root = mkdtempSync(
			join(
				fileURLToPath(new URL("../../../../../../.spike/", import.meta.url)),
				"devhub-over-",
			),
		);
		try {
			const pid =
				host === "alive" ? process.pid : spawnSync("/bin/sh", ["-c", ":"]).pid;
			writeFileSync(join(root, "pid"), `${String(pid)}\n`);
			writeFileSync(join(root, "out"), journal);
			// More than a pipe holds: a script that left it unread would break
			// the write however slowly it ran.
			const said = spawnSync(
				"/bin/sh",
				["-c", OVER_SCRIPT, LINK_COMMAND.over, root],
				{ encoding: "utf8", input: "x".repeat(1 << 20) },
			);
			expect(said.error).toBeUndefined();
			expect(said.stdout.trim()).toBe(answer);
			expect(readFileSync(join(root, "out"), "utf8")).toBe(journal);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("a host whose replacement begins as it is looked at", () => {
	/**
	 * A state directory whose host is gone (a process already waited for),
	 * and a `cat` that, as the `nth` read of its `pid` lands, writes
	 * `replacing`: DevHub began a replacement and hung the old host up
	 * between a look for `replacing` and the look at the host.
	 */
	function replacedWhileLooked(nth: number) {
		const root = mkdtempSync(
			join(
				fileURLToPath(new URL("../../../../../../.spike/", import.meta.url)),
				"devhub-replacing-",
			),
		);
		const directory = join(root, "state");
		const shims = join(root, "bin");
		mkdirSync(directory);
		mkdirSync(shims);
		const gone = spawnSync("/bin/sh", ["-c", ":"]).pid;
		writeFileSync(join(directory, "pid"), `${String(gone)}\n`);
		writeFileSync(join(directory, "out"), '{"before":"replacement"}\n');
		writeFileSync(
			join(shims, "cat"),
			`#!/bin/sh\nPATH=${process.env.PATH ?? ""}\ncase $1 in */pid) printf x >>"${shims}/reads"; [ "$(( $(wc -c <"${shims}/reads") ))" -ne ${String(nth)} ] || printf '{"mark":"next"}\\n' >"\${1%/pid}/replacing" ;; esac\nexec cat "$@"\n`,
		);
		chmodSync(join(shims, "cat"), 0o755);
		const env = { ...process.env, PATH: `${shims}:${process.env.PATH ?? ""}` };
		return { root, directory, env };
	}

	it("is followed on: the journal does not end while the next host is on its way", async () => {
		const { root, directory, env } = replacedWhileLooked(1);
		const stream = spawn(
			"/bin/sh",
			["-c", STREAM_SCRIPT, STREAM_NAME, directory, "0", "1"],
			{ env, stdio: ["pipe", "pipe", "pipe"] },
		);
		try {
			let out = "";
			let err = "";
			stream.stdout.on("data", (chunk: Buffer) => {
				out += chunk.toString("utf8");
			});
			stream.stderr.on("data", (chunk: Buffer) => {
				err += chunk.toString("utf8");
			});
			const ended = new Promise<number | null>((resolve) => {
				stream.on("close", (code) => {
					resolve(code);
				});
			});
			const following = new Promise<void>((resolve) => {
				stream.stdout.on("data", () => {
					if (out.includes('{"before":"replacement"}\n')) resolve();
				});
			});
			const first = await Promise.race([
				following.then(() => "following" as const),
				ended.then(() => "ended" as const),
			]);
			expect({ first, out, err }).toEqual({
				first: "following",
				out: '{"before":"replacement"}\n',
				err: "",
			});
			// The next host could not start, and said so: the journal ends.
			writeFileSync(join(directory, "exit"), "host\n");
			rmSync(join(directory, "replacing"));
			expect(await ended).toBe(0);
		} finally {
			stream.kill("SIGKILL");
			rmSync(root, { recursive: true, force: true });
		}
	}, 20_000);

	it("is running: the next host is on its way, it has not vanished", () => {
		const { root, directory, env } = replacedWhileLooked(1);
		try {
			const verdict = execFileSync(
				"/bin/sh",
				["-c", ENDING_SCRIPT, "devhub-agent-ending", directory],
				{ encoding: "utf8", env },
			);
			expect(verdict.split("\n")[0]).toBe("running");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describeHostLink("local", () => new LocalRuntime());
