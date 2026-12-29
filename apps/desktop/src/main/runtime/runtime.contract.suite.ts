/**
 * What any `Runtime` must do, asked of every implementation there is.
 *
 * The definition of the interface, written as cases rather than as a
 * docstring: the one way the promise the seam makes — *a feature that works on
 * one machine works on the other* — is checked rather than asserted.
 *
 * A suite, not a test file: vitest does not collect it, and each runtime's
 * own test file runs it once (`runtime.contract.test.ts` for the local one,
 * `ssh.test.ts` for ssh). Were it a test file, importing it would run its
 * local instance again inside every file that runs another.
 */

import { needs } from "../../model/needs.testKit.js";
import { lacksPermissions } from "../../model/scratch.testKit.js";
import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import {
	chmod,
	link,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	rm,
	stat,
	symlink,
	truncate,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { makeTempDir } from "../../model/temp.testKit.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalise } from "../cli/canonical.js";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken, PortFailure } from "../terminal/ports.js";
import type { ExecLimits, Runtime, ExecRequest } from "./runtime.js";
import {
	closed,
	nextMessage,
	testChannel,
} from "../../ipc/eventPort.testKit.js";
import { ANY_VERSION, versionOf } from "./wholeFile.js";
import { readText, writeNewText, writeText } from "./wholeText.js";
import { versionsBy } from "./filesByCommand.js";
import { listingVersion } from "./wholeFileScripts.js";
import { anExec } from "./runtime.testKit.js";

const TRUNCATING: ExecLimits = {
	stdoutBytes: 64 * 1024,
	stderrBytes: 8 * 1024,
	overflow: { kind: "truncate" },
};

function run(
	runtime: Runtime,
	argv: readonly string[],
	extra: Partial<
		Pick<ExecRequest, "cwd" | "stdin" | "limits" | "cancel"> & {
			timeoutMs: number;
		}
	> = {},
) {
	return runtime.exec(
		anExec(argv, {
			cwd: extra.cwd,
			env: { PATH: process.env["PATH"] },
			stdin: extra.stdin,
			deadline: OperationDeadline.in(extra.timeoutMs ?? 10_000),
			cancel: extra.cancel ?? new CancellationToken(),
			limits: extra.limits ?? TRUNCATING,
		}),
	);
}

/**
 * A far program that speaks the link's framing (`ipc/frames.ts`), written
 * here from the bytes up rather than with that file, so that the two are
 * checked against each other. It answers each message with `{ echo }` on the
 * same port, an `"end"` message with that port's end, and stops at EOF.
 */
const LINK_ECHO = `
let pending = Buffer.alloc(0);
const send = (body) => {
	const bytes = Buffer.from(JSON.stringify(body), "utf8");
	const header = Buffer.alloc(4);
	header.writeUInt32BE(bytes.length, 0);
	process.stdout.write(Buffer.concat([header, bytes]));
};
process.stdin.on("data", (chunk) => {
	pending = Buffer.concat([pending, chunk]);
	while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32BE(0)) {
		const size = pending.readUInt32BE(0);
		const frame = JSON.parse(pending.subarray(4, 4 + size).toString("utf8"));
		pending = pending.subarray(4 + size);
		if (frame.end) continue;
		if (frame.message === "end") send({ port: frame.port, end: true });
		else send({ port: frame.port, message: { echo: frame.message } });
	}
});
process.stdin.on("end", () => process.stdout.end(() => process.exit(0)));
`;

/** Every case any runtime has to pass. */
export function describeRuntimeContract(
	name: string,
	make: () => Runtime,
): void {
	describe(`${name} runtime contract`, () => {
		let runtime: Runtime;
		let scratch: string;

		beforeEach(async () => {
			runtime = make();
			scratch = makeTempDir("devhub-runtime-");
		});
		afterEach(async () => {
			await rm(scratch, { recursive: true, force: true });
		});

		describe("exec", () => {
			it("answers with what the command wrote and how it ended", async () => {
				const result = await run(runtime, ["/bin/echo", "hello"]);
				expect(result.stdout.toString("utf8")).toBe("hello\n");
				expect(result.code).toBe(0);
				expect(result.signal).toBeNull();
			});

			it("carries a non-zero exit rather than throwing for it", async () => {
				const result = await run(runtime, ["/bin/sh", "-c", "exit 3"]);
				expect(result.code).toBe(3);
			});

			it("keeps stderr apart from stdout", async () => {
				const result = await run(runtime, [
					"/bin/sh",
					"-c",
					"echo out; echo err >&2",
				]);
				expect(result.stdout.toString("utf8")).toBe("out\n");
				expect(result.stderr.toString("utf8")).toBe("err\n");
			});

			it("passes each argument as one word, whatever is in it", async () => {
				// The property `exec` takes an argv for. A remote runtime gets it
				// back by quoting; a local one gets it from `spawn`; neither may
				// let a space, a quote or a `$` split or expand.
				const awkward = "one two 'three' $HOME\nfour";
				const result = await run(runtime, ["/bin/echo", "-n", awkward]);
				expect(result.stdout.toString("utf8")).toBe(awkward);
			});

			it("runs where it was told to", async () => {
				const result = await run(runtime, ["/bin/pwd"], { cwd: scratch });
				expect(result.stdout.toString("utf8").trim()).toBe(
					await runtime.realpath(scratch),
				);
			});

			it("puts the environment it was given on the command", async () => {
				const result = await runtime.exec(
					anExec(["/bin/sh", "-c", 'printf %s "$DEVHUB_CONTRACT"'], {
						env: { DEVHUB_CONTRACT: "yes" },
						limits: TRUNCATING,
					}),
				);
				expect(result.stdout.toString("utf8")).toBe("yes");
			});

			it("runs a command that names no environment in the machine's own, never an empty one", async () => {
				// The default that keeps a caller who forgets `env` from
				// starting a shell whose PATH finds none of the person's tools.
				//
				const machine = await runtime.environment();
				expect(machine["PATH"]).toBeTruthy();
				const result = await runtime.exec(
					anExec(["/bin/sh", "-c", 'printf %s "$PATH"'], {
						limits: TRUNCATING,
					}),
				);
				expect(result.stdout.toString("utf8")).toBe(machine["PATH"]);
			});

			it("feeds stdin without putting it on the command line", async () => {
				const result = await run(runtime, ["/bin/cat"], {
					stdin: Buffer.from("a secret\n", "utf8"),
				});
				expect(result.stdout.toString("utf8")).toBe("a secret\n");
			});

			it("truncates an over-long answer when asked to", async () => {
				const result = await run(
					runtime,
					["/bin/sh", "-c", "printf 'xxxxxx'"],
					{
						limits: {
							stdoutBytes: 2,
							stderrBytes: 2,
							overflow: { kind: "truncate" },
						},
					},
				);
				expect(result.stdout.toString("utf8")).toBe("xx");
				expect(result.code).toBe(0);
			});

			it("refuses an over-long answer when asked to", async () => {
				await expect(
					run(runtime, ["/bin/sh", "-c", "printf 'xxxxxx'"], {
						limits: {
							stdoutBytes: 2,
							stderrBytes: 2,
							overflow: {
								kind: "fail",
								failure: () => new Error("too much"),
							},
						},
					}),
				).rejects.toThrow("too much");
			});

			it("gives up on silence at the deadline", async () => {
				await expect(
					run(runtime, ["/bin/sleep", "30"], { timeoutMs: 60 }),
				).rejects.toMatchObject({ code: "timed_out" });
			});

			it("stops when the operation is abandoned", async () => {
				const cancel = new CancellationToken();
				const running = run(runtime, ["/bin/sleep", "30"], { cancel });
				cancel.cancel();
				await expect(running).rejects.toBeInstanceOf(PortFailure);
			});

			it("says a program is unavailable rather than hanging", async () => {
				await expect(
					run(runtime, [join(scratch, "no-such-program")]),
				).rejects.toMatchObject({ code: "unavailable" });
			});
		});

		describe("spawnStream", () => {
			function stream(argv: readonly string[], extra: { cwd?: string } = {}) {
				return runtime.spawnStream({
					argv,
					cwd: extra.cwd,
					env: { PATH: process.env["PATH"], DEVHUB_CONTRACT: "streamed" },
					cancel: new CancellationToken(),
				});
			}

			async function everything(
				stdout: AsyncIterable<Buffer>,
			): Promise<string> {
				const chunks: Buffer[] = [];
				for await (const chunk of stdout) chunks.push(chunk);
				return Buffer.concat(chunks).toString("utf8");
			}

			it("delivers bytes while the program is still running, exactly as written", async () => {
				// `read` waits on the stdin DevHub holds open, so the program is
				// alive when the first line arrives: a line that only came at the
				// end would be an exec, not a stream.
				const running = stream([
					"/bin/sh",
					"-c",
					`printf '{"a":1}\\n\\r\\n'; read -r never`,
				]);
				const iterator = running.stdout[Symbol.asyncIterator]();
				const first = await iterator.next();
				expect(first.done).toBe(false);
				expect(Buffer.from(first.value as Buffer).toString("utf8")).toBe(
					'{"a":1}\n\r\n',
				);
				running.kill();
				await iterator.return?.();
				const end = await running.ended;
				expect(end.signal ?? end.code).not.toBe(0);
			});

			it("carries the exit code and the end of stderr", async () => {
				const running = stream([
					"/bin/sh",
					"-c",
					'echo out; echo "why it stopped" >&2; exit 3',
				]);
				expect(await everything(running.stdout)).toBe("out\n");
				const end = await running.ended;
				expect(end.code).toBe(3);
				expect(end.stderr.toString("utf8")).toBe("why it stopped\n");
			});

			it("runs where it was told to, in the environment it was given", async () => {
				const running = stream(
					["/bin/sh", "-c", 'pwd -P; printf %s "$DEVHUB_CONTRACT"'],
					{ cwd: scratch },
				);
				expect(await everything(running.stdout)).toBe(
					`${await runtime.realpath(scratch)}\nstreamed`,
				);
				expect((await running.ended).code).toBe(0);
			});

			it("runs a program that names no environment in the machine's own", async () => {
				const machine = await runtime.environment();
				expect(machine["PATH"]).toBeTruthy();
				const running = runtime.spawnStream({
					argv: ["/bin/sh", "-c", 'printf %s "$PATH"'],
					cancel: new CancellationToken(),
				});
				expect(await everything(running.stdout)).toBe(machine["PATH"]);
				expect((await running.ended).code).toBe(0);
			});

			it("stops when the operation is abandoned", async () => {
				const cancel = new CancellationToken();
				const running = runtime.spawnStream({
					argv: ["/bin/sh", "-c", "sleep 30"],
					env: { PATH: process.env["PATH"] },
					cancel,
				});
				cancel.cancel();
				expect(await everything(running.stdout)).toBe("");
				const end = await running.ended.then(
					(ended) => ended,
					(failure: unknown) => failure,
				);
				// Stopped before it started is a cancellation; stopped after, a
				// signal. Either way it is over, and it says so.
				if (end instanceof PortFailure) expect(end.code).toBe("cancelled");
				else expect((end as { signal: string | null }).signal).not.toBeNull();
			});

			it("writes what its source sends to stdin while the program runs, and closing the source is EOF", async () => {
				const { near, far } = testChannel();
				const running = runtime.spawnStream({
					argv: ["/bin/sh", "-c", "cat; echo eof"],
					env: { PATH: process.env["PATH"] },
					cancel: new CancellationToken(),
					source: far,
				});
				const iterator = running.stdout[Symbol.asyncIterator]();
				near.postMessage(new TextEncoder().encode("ping\n"));
				let echoed = "";
				while (!echoed.includes("ping\n")) {
					const next = await iterator.next();
					expect(next.done).toBe(false);
					echoed += Buffer.from(next.value as Buffer).toString("utf8");
				}
				expect(echoed).toBe("ping\n");
				// Still running: the program has seen no EOF yet.
				near.postMessage(new TextEncoder().encode("pong\n"));
				near.close();
				let rest = "";
				for (;;) {
					const next = await iterator.next();
					if (next.done === true) break;
					rest += Buffer.from(next.value as Buffer).toString("utf8");
				}
				expect(rest).toBe("pong\neof\n");
				expect((await running.ended).code).toBe(0);
			});

			it("takes a null from its source as EOF too", async () => {
				const { near, far } = testChannel();
				const running = runtime.spawnStream({
					argv: ["/bin/sh", "-c", "cat; echo eof"],
					env: { PATH: process.env["PATH"] },
					cancel: new CancellationToken(),
					source: far,
				});
				near.postMessage(new TextEncoder().encode("a"));
				near.postMessage(null);
				expect(await everything(running.stdout)).toBe("aeof\n");
				expect((await running.ended).code).toBe(0);
				near.close();
			});

			it("carries several ports over one stdin and stdout as a link", async () => {
				const one = testChannel();
				const seven = testChannel();
				const running = runtime.spawnStream({
					argv: [process.execPath, "-e", LINK_ECHO],
					env: { PATH: process.env["PATH"] },
					cancel: new CancellationToken(),
					link: new Map([
						[1, one.far],
						[7, seven.far],
					]),
				});
				const reading = everything(running.stdout);
				one.near.postMessage({ jsonrpc: "2.0", id: 1, method: "a" });
				seven.near.postMessage(["seven", null, 7]);
				expect(await nextMessage(one.near)).toEqual({
					echo: { jsonrpc: "2.0", id: 1, method: "a" },
				});
				expect(await nextMessage(seven.near)).toEqual({
					echo: ["seven", null, 7],
				});
				// The program ends port 1: it is closed here.
				const oneClosed = closed(one.near);
				one.near.postMessage("end");
				await oneClosed;
				// Every port closed, so its stdin is over, and so is it.
				seven.near.close();
				expect(await reading).toBe("");
				expect((await running.ended).code).toBe(0);
			});

			it("ends a link whose program breaks the framing, and says why", async () => {
				const { near, far } = testChannel();
				const shut = closed(near);
				const running = runtime.spawnStream({
					argv: ["/bin/sh", "-c", "printf 'garbage!'; exec cat"],
					env: { PATH: process.env["PATH"] },
					cancel: new CancellationToken(),
					link: new Map([[0, far]]),
				});
				expect(await everything(running.stdout)).toBe("");
				const failure = await running.ended.then(
					() => undefined,
					(caught: unknown) => caught,
				);
				expect(failure).toBeInstanceOf(PortFailure);
				expect((failure as PortFailure).code).toBe("failed");
				expect(String(failure)).toMatch(/framing/u);
				await shut;
			});

			it("says a program is unavailable rather than streaming nothing", async () => {
				const running = stream(["/nonexistent/devhub-no-such-program"]);
				expect(await everything(running.stdout)).toBe("");
				const failure = await running.ended.then(
					() => undefined,
					(caught: unknown) => caught,
				);
				expect(failure).toBeInstanceOf(PortFailure);
				expect((failure as PortFailure).code).toBe("unavailable");
			});
		});

		describe("probes", () => {
			it("tells a directory from a file from nothing there", async () => {
				await writeFile(join(scratch, "a-file"), "x");
				expect(await runtime.stat(scratch)).toBe("directory");
				expect(await runtime.stat(join(scratch, "a-file"))).toBe("file");
				expect(await runtime.stat(join(scratch, "nope"))).toBe("absent");
			});

			it("says nothing-there for a path under a file, not a failure", async () => {
				// `ENOTDIR`. It is the same answer as `ENOENT` and always has
				// been: there is nothing at that path.
				await writeFile(join(scratch, "a-file"), "x");
				expect(await runtime.stat(join(scratch, "a-file", "deeper"))).toBe(
					"absent",
				);
			});

			it("reads a text whole or not at all", async () => {
				const path = join(scratch, "long");
				await writeFile(path, "abcdefghij");
				await expect(readText(runtime, path, 4)).rejects.toThrow(
					/大きすぎるため読みませんでした（10 バイト/u,
				);
				expect(await readText(runtime, path, 10)).toBe("abcdefghij");
				expect(
					await readText(runtime, join(scratch, "absent"), 10),
				).toBeUndefined();
			});

			it("writes a text over whatever is there, and a new one only where the name is free", async () => {
				const path = join(scratch, "written");
				await writeText(runtime, path, "hi", 0o600);
				await writeText(runtime, path, "ho", 0o600);
				expect(await writeNewText(runtime, path, "mine", 0o600)).toBe(false);
				// What is there already says the same: it is still not one made here.
				expect(await writeNewText(runtime, path, "ho", 0o600)).toBe(false);
				expect(await readText(runtime, path, 64)).toBe("ho");
				expect(
					await writeNewText(runtime, join(scratch, "free"), "x", 0o600),
				).toBe(true);
			});

			it("takes a name as a name, whatever a shell would make of it", async () => {
				// Asked as folders they are not: the refusal names each one, and
				// must not run it.
				const names = [
					"$(touch ran)",
					"`touch ran`",
					"a \"b\" 'c' \\ $HOME",
					"-n",
				];
				for (const name of names) {
					const path = join(scratch, name);
					for (const ask of [
						() => runtime.readdir(path),
						() => runtime.realpath(path),
					])
						await expect(ask()).rejects.toMatchObject({
							path,
							code: "ENOENT",
						});
					await writeFile(path, "x");
					await expect(runtime.readdir(path)).rejects.toMatchObject({
						path,
						code: "ENOTDIR",
					});
					expect(await runtime.realpath(path)).toBe(
						join(await runtime.realpath(scratch), name),
					);
				}
				// The fake host's commands run in this process's directory.
				expect(existsSync("ran")).toBe(false);
			});

			it("lists a directory, saying which entries are directories", async () => {
				await runtime.makeDirectory(join(scratch, "sub"));
				await writeFile(join(scratch, "leaf"), "x");
				const entries = [...(await runtime.readdir(scratch))].sort(
					(left, right) => left.name.localeCompare(right.name),
				);
				expect(entries).toEqual([
					{ name: "leaf", directory: false },
					{ name: "sub", directory: true },
				]);
			});

			it("removes a tree, and removing nothing is not a failure", async () => {
				await runtime.makeDirectory(join(scratch, "tree", "deep"));
				await writeFile(join(scratch, "tree", "deep", "leaf"), "x");
				await runtime.removeTree(join(scratch, "tree"));
				expect(await runtime.stat(join(scratch, "tree"))).toBe("absent");
				await runtime.removeTree(join(scratch, "tree"));
			});

			it("canonicalises a path", async () => {
				await runtime.makeDirectory(join(scratch, "real"));
				expect(await runtime.realpath(join(scratch, "real", ".."))).toBe(
					await runtime.realpath(scratch),
				);
			});

			it("canonicalises a file that is a link, by way of others, to where it really is", async () => {
				const real = await runtime.realpath(scratch);
				await runtime.makeDirectory(join(scratch, "in"));
				await runtime.makeDirectory(join(scratch, "out", "deep"));
				await writeFile(join(scratch, "out", "deep", "leaf"), "x");
				await symlink("deep/leaf", join(scratch, "out", "near"));
				await symlink("../out/near", join(scratch, "in", "far"));
				expect(await runtime.realpath(join(scratch, "in", "far"))).toBe(
					join(real, "out", "deep", "leaf"),
				);
			});

			it("resolves a path for an open in one answer as the walk does step by step", async () => {
				const real = await runtime.realpath(scratch);
				await runtime.makeDirectory(join(scratch, "project", "src"));
				await writeFile(join(scratch, "project", "src", "main.ts"), "");
				await symlink(join(real, "project"), join(scratch, "link"));
				await symlink(join(real, "nowhere"), join(scratch, "dangling"));
				await symlink("project/../nowhere", join(scratch, "relative"));
				await symlink(
					join(real, "project", "src", "main.ts"),
					join(scratch, "file-link"),
				);
				// The same runtime, asked one question at a time.
				const stepByStep = {
					stat: (path: string) => runtime.stat(path),
					realpath: (path: string) => runtime.realpath(path),
					linkAt: (path: string) => runtime.linkAt(path),
				};
				for (const path of [
					join(scratch, "link", "src", "main.ts"),
					join(scratch, "link"),
					join(scratch, "link", "src", "new.ts"),
					join(scratch, "link", "new", "deeper", "x.ts"),
					join(scratch, "link", "src") + "/",
					join(scratch, "dangling"),
					join(scratch, "dangling", "new.ts"),
					join(scratch, "relative"),
					join(scratch, "file-link"),
					"/",
				]) {
					expect(await canonicalise(runtime, path)).toEqual(
						await canonicalise(stepByStep, path),
					);
				}
				expect(
					await canonicalise(runtime, join(scratch, "link", "src", "new.ts")),
				).toEqual({
					path: join(real, "project", "src", "new.ts"),
					kind: "absent",
				});
				expect(await canonicalise(runtime, join(scratch, "relative"))).toEqual({
					path: join(real, "nowhere"),
					kind: "absent",
				});
			});

			it("answers with a home directory", async () => {
				expect(await runtime.home()).toMatch(/^\//u);
			});
		});

		/**
		 * A watch that is a poll (`cadence.headWatchPollMs`: ssh's, every 2 s)
		 * sees a change on the first poll to start after it, which is the
		 * tick after next when a poll is still in flight, and each poll is a
		 * round trip of its own; arming the watch is a few more. On a loaded
		 * machine that took a case past vitest's default 5 s, which was all a
		 * case had, its wait for the watch included.
		 */
		const firesWithinMs = () =>
			5000 + 2 * (runtime.cadence.headWatchPollMs ?? 0);

		/**
		 * Write with `write` until `fired` says the watch has; a watch that
		 * never does is said with what the machine was asked meanwhile, which
		 * tells a poll that never ran from one that saw nothing new.
		 */
		async function writtenUntilFired(
			write: () => Promise<void>,
			fired: () => boolean,
		): Promise<void> {
			const before = runtime.reading().execsLastMinute;
			const started = Date.now();
			let writes = 0;
			try {
				await vi.waitUntil(
					async () => {
						await write();
						writes += 1;
						return fired();
					},
					{ timeout: firesWithinMs(), interval: 50 },
				);
			} catch (failure) {
				const now = runtime.reading();
				throw new Error(
					`the watch did not fire in ${String(Date.now() - started)} ms of ${String(writes)} writes: ${String(now.execsLastMinute - before)} commands ran on the machine meanwhile (a poll every ${String(runtime.cadence.headWatchPollMs)} ms); its reading: ${JSON.stringify(now)}`,
					{ cause: failure },
				);
			}
		}

		describe("watchGitDirectory", { timeout: 30_000 }, () => {
			it("fires when the git directory is written to", async () => {
				await runtime.makeDirectory(join(scratch, "repo", ".git", "refs"));
				let fired = 0;
				const watcher = await runtime.watchGitDirectory(
					join(scratch, "repo"),
					() => {
						fired += 1;
					},
					() => {},
				);
				// Kept writing until it is seen: arming a watch is not
				// instantaneous on every platform, and a single write racing the
				// arm would make this a test of the scheduler.
				await writtenUntilFired(
					() =>
						writeFile(
							join(scratch, "repo", ".git", "HEAD"),
							`ref: x${String(fired)}\n`,
						),
					() => fired > 0,
				);
				watcher.close();
			});

			it("follows a linked worktree's `.git` file to the real directory", async () => {
				await runtime.makeDirectory(
					join(scratch, "main", ".git", "worktrees", "w", "refs"),
				);
				await runtime.makeDirectory(join(scratch, "linked"));
				await writeFile(
					join(scratch, "linked", ".git"),
					`gitdir: ${join(scratch, "main", ".git", "worktrees", "w")}\n`,
				);
				let fired = 0;
				const watcher = await runtime.watchGitDirectory(
					join(scratch, "linked"),
					() => {
						fired += 1;
					},
					() => {},
				);
				await writtenUntilFired(
					() =>
						writeFile(
							join(scratch, "main", ".git", "worktrees", "w", "HEAD"),
							`ref: y${String(fired)}\n`,
						),
					() => fired > 0,
				);
				watcher.close();
			});

			it("refuses a folder that is not a checkout at all", async () => {
				await runtime.makeDirectory(join(scratch, "plain"));
				await expect(
					runtime.watchGitDirectory(
						join(scratch, "plain"),
						() => {},
						() => {},
					),
				).rejects.toThrow();
			});
		});

		describe("a whole file, read or saved in one act", () => {
			const bytes = (text: string) => Buffer.from(text, "utf8");
			const version = (text: string) => versionOf(bytes(text));
			const upTo = (atMost: number) => ({ atMost });
			const MUCH = upTo(1 << 20);

			it("reads its bytes as they are, a NUL and an empty file included", async () => {
				const path = join(scratch, "f");
				const body = Buffer.from([0, 10, 13, 255, 0, 10]);
				await writeFile(path, body);
				expect(await runtime.readFile(path, MUCH)).toEqual({
					kind: "bytes",
					bytes: body,
				});
				await writeFile(path, "");
				expect(await runtime.readFile(path, MUCH)).toEqual({
					kind: "bytes",
					bytes: Buffer.alloc(0),
				});
			});

			it("never says that nothing is there of what it could not look at", async () => {
				// The one a test can make without being refused by permissions: a
				// failing disk and a network drive that has gone say theirs alike.
				const loop = join(scratch, "loop");
				await symlink("loop", loop);
				for (const path of [loop, join(loop, "in")]) {
					await expect(runtime.stat(path)).rejects.toMatchObject({
						code: "ELOOP",
					});
					await expect(runtime.readFile(path, MUCH)).rejects.toMatchObject({
						code: "ELOOP",
					});
				}
				await symlink("nowhere", join(scratch, "dangling"));
				expect(await runtime.stat(join(scratch, "dangling"))).toBe("absent");
				await writeFile(join(scratch, "file"), "");
				expect(await runtime.stat(join(scratch, "file", "in"))).toBe("absent");
			});

			it("says a file's own path where a link led to it", async () => {
				const folder = join(await realpath(scratch), "d");
				const path = join(folder, "日 本");
				await mkdir(folder);
				await writeFile(path, "one\n");
				await symlink("d/日 本", join(folder, "..", "file"));
				await symlink("d", join(folder, "..", "folder"));
				const found = { kind: "bytes", bytes: bytes("one\n") };
				expect(await runtime.readFile(path, MUCH)).toEqual(found);
				for (const link of ["file", "folder/日 本"])
					expect(
						await runtime.readFile(join(folder, "..", link), MUCH),
					).toEqual({ ...found, real: path });
			});

			it("says what is no file to read or to save into", async () => {
				const none = join(scratch, "permission denied.txt");
				expect(await runtime.readFile(none, MUCH)).toEqual({ kind: "absent" });
				expect(await runtime.readFile(scratch, MUCH)).toEqual({
					kind: "directory",
				});
				expect(await runtime.readFile("/dev/null", MUCH)).toEqual({
					kind: "special",
				});
				for (const over of [null, ANY_VERSION, version("x")]) {
					expect(await runtime.saveFile(scratch, bytes("x"), over)).toEqual({
						kind: "directory",
					});
					expect(await runtime.saveFile("/dev/null", bytes("x"), over)).toEqual(
						{ kind: "special" },
					);
				}
			});

			it("says the size of one that is too large, and sends none of it", async () => {
				const path = join(scratch, "large");
				await writeFile(path, "1234");
				expect((await runtime.readFile(path, upTo(4))).kind).toBe("bytes");
				expect(await runtime.readFile(path, upTo(3))).toEqual({
					kind: "large",
					bytes: 4,
				});
				// Sparse: read, it would be past every limit there is.
				await truncate(path, 8 * 1024 ** 3);
				expect(
					await runtime.readFile(path, { ...MUCH, unless: version("1234") }),
				).toEqual({ kind: "large", bytes: 8 * 1024 ** 3 });
			});

			it("does not send the version the asker has", async () => {
				const path = join(scratch, "f");
				await writeFile(path, "one\n");
				const same = { kind: "same", version: version("one\n") };
				expect(
					await runtime.readFile(path, { ...MUCH, unless: version("one\n") }),
				).toEqual(same);
				expect(
					await runtime.readFile(path, { ...MUCH, unless: ANY_VERSION }),
				).toEqual(same);
				expect(
					await runtime.readFile(path, { ...MUCH, unless: version("two\n") }),
				).toEqual({ kind: "bytes", bytes: bytes("one\n") });
			});

			it("tells the versions of many files and folders in one command", async () => {
				const folder = join(scratch, "d");
				const empty = join(scratch, "empty");
				const large = join(scratch, "large");
				await mkdir(join(folder, "a"), { recursive: true });
				await mkdir(empty);
				await writeFile(large, "12345");
				for (const name of ["a.txt", "a b", ".dot", "B", "-l", "日本"])
					await writeFile(join(folder, name), "1234");
				const of = (as: "file" | "folder", path: string) => ({ as, path });
				expect(
					await versionsBy(
						(request) => runtime.exec(request),
						[
							of("file", join(folder, "a b")),
							of("folder", folder),
							of("file", join(scratch, "gone")),
							of("file", folder),
							of("file", "/dev/null"),
							of("file", large),
							of("folder", large),
							of("folder", join(scratch, "gone")),
							of("folder", empty),
							of("file", join(folder, "日本")),
						],
						4,
					),
				).toEqual([
					version("1234"),
					listingVersion(await runtime.readdir(folder)),
					null,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					listingVersion([]),
					version("1234"),
				]);
			});

			it("saves over the version it was read at, and over no other", async () => {
				const path = join(scratch, "f");
				await writeFile(path, "one\n");
				expect(
					await runtime.saveFile(path, bytes("two\n"), version("one\n")),
				).toEqual({
					kind: "written",
					version: version("two\n"),
					created: false,
				});
				for (const over of [version("one\n"), null])
					expect(await runtime.saveFile(path, bytes("mine\n"), over)).toEqual({
						kind: "changed",
					});
				expect(await readFile(path, "utf8")).toBe("two\n");
				// The answer to the first save lost: asked again, it is there.
				expect(
					await runtime.saveFile(path, bytes("two\n"), version("one\n")),
				).toEqual({
					kind: "written",
					version: version("two\n"),
					created: false,
				});
				expect(
					(await runtime.saveFile(path, bytes(""), ANY_VERSION)).kind,
				).toBe("written");
				expect(await readFile(path, "utf8")).toBe("");
			});

			it("saves a new file only where nothing is, and none where one was", async () => {
				const path = join(scratch, "new");
				expect(
					await runtime.saveFile(path, bytes("x"), version("was here")),
				).toEqual({ kind: "changed" });
				expect(existsSync(path)).toBe(false);
				expect(await runtime.saveFile(path, bytes("x"), null)).toEqual({
					kind: "written",
					version: version("x"),
					created: true,
				});
				expect(await readFile(path, "utf8")).toBe("x");
				await expect(
					runtime.saveFile(join(scratch, "no", "f"), bytes("x"), null),
				).rejects.toMatchObject({ code: "ENOENT" });
			});

			it("keeps the file's mode, its other names and the link it is reached by", async () => {
				const path = join(scratch, "run.sh");
				await writeFile(path, "one\n");
				await chmod(path, 0o751);
				await link(path, join(scratch, "hard"));
				await symlink(path, join(scratch, "soft"));
				const before = await stat(path);
				await runtime.saveFile(
					join(scratch, "soft"),
					bytes("two\n"),
					version("one\n"),
				);
				const after = await stat(path);
				expect(after.ino).toBe(before.ino);
				expect(after.mode).toBe(before.mode);
				expect(await readFile(join(scratch, "hard"), "utf8")).toBe("two\n");
				expect((await lstat(join(scratch, "soft"))).isSymbolicLink()).toBe(
					true,
				);
			});

			it("gives a new file the mode asked, whatever the umask, and leaves an existing one its own", async () => {
				const mode = async (path: string) => (await stat(path)).mode & 0o777;
				for (const [name, wanted, over] of [
					["private", 0o600, null],
					["program", 0o755, ANY_VERSION],
					["shared", 0o666, null],
				] as const) {
					const path = join(scratch, name);
					expect(
						(await runtime.saveFile(path, bytes("x"), over, wanted)).kind,
					).toBe("written");
					expect(await mode(path)).toBe(wanted);
				}
				const kept = join(scratch, "kept");
				await writeFile(kept, "one\n");
				await chmod(kept, 0o751);
				for (const over of [version("one\n"), ANY_VERSION]) {
					await runtime.saveFile(kept, bytes("two\n"), over, 0o600);
					expect(await mode(kept)).toBe(0o751);
				}
				const named = join(scratch, "named");
				await symlink(named, join(scratch, "to-named"));
				await runtime.saveFile(
					join(scratch, "to-named"),
					bytes("x"),
					null,
					0o600,
				);
				expect(await mode(named)).toBe(0o600);
			});

			it("takes a file written while it was looked at for no version of it", async () => {
				const path = join(scratch, "written");
				await writeFile(path, "");
				await truncate(path, 128 * 1024 ** 2);
				const over = await runtime.readFile(path, {
					atMost: 1024 ** 3,
					unless: ANY_VERSION,
				});
				if (over.kind !== "same") throw new Error(over.kind);
				// The same byte again and again: neither its size nor its version
				// tells of it.
				const file = await open(path, "r+");
				let going = true;
				const writing = (async () => {
					while (going) {
						await file.write(Buffer.alloc(1), 0, 1, 0);
						await new Promise((next) => setTimeout(next, 1));
					}
				})();
				try {
					// Its kind alone: a failure would print the bytes.
					expect((await runtime.readFile(path, upTo(1024 ** 3))).kind).toBe(
						"changing",
					);
					expect(
						await runtime.saveFile(path, bytes("mine\n"), over.version),
					).toEqual({ kind: "changed" });
				} finally {
					going = false;
					await writing;
					await file.close();
				}
				expect((await stat(path)).size).toBe(128 * 1024 ** 2);
			});

			it("writes a link to nothing through, to the file it names", async () => {
				const target = join(scratch, "target");
				const dangling = join(scratch, "dangling");
				await symlink(target, dangling);
				expect(await runtime.readFile(dangling, MUCH)).toEqual({
					kind: "absent",
				});
				expect(
					await runtime.saveFile(dangling, bytes("x"), null),
				).toMatchObject({ kind: "written", created: true });
				expect(await readFile(target, "utf8")).toBe("x");
				expect((await lstat(dangling)).isSymbolicLink()).toBe(true);
			});

			it("takes any name as a name", async () => {
				for (const name of [
					"$(touch ran)",
					"`touch ran`",
					"a \"b\" 'c' \\ $HOME",
					"-n",
					"two\nlines",
					" lead",
					"日本語 é.txt",
					"*",
				]) {
					const path = join(scratch, name);
					expect(await runtime.saveFile(path, bytes(name), null)).toMatchObject(
						{ kind: "written", created: true },
					);
					expect(await runtime.readFile(path, MUCH)).toEqual({
						kind: "bytes",
						bytes: bytes(name),
					});
					expect(await readFile(path, "utf8")).toBe(name);
				}
				// The fake host's commands run in this process's directory.
				expect(existsSync("ran")).toBe(false);
			});

			it(
				"says what it may not read or write, and changes nothing",
				needs(lacksPermissions),
				async () => {
					const path = join(scratch, "f");
					await writeFile(path, "one\n");
					await chmod(path, 0o444);
					await expect(
						runtime.saveFile(path, bytes("x"), version("one\n")),
					).rejects.toMatchObject({ path, code: "EACCES" });
					await chmod(path, 0o000);
					await expect(runtime.readFile(path, MUCH)).rejects.toMatchObject({
						path,
						code: "EACCES",
					});
					await chmod(path, 0o600);
					expect(await readFile(path, "utf8")).toBe("one\n");
					// A folder it may not look into: not "nothing is there".
					const shut = join(scratch, "shut");
					await mkdir(shut);
					await writeFile(join(shut, "f"), "one\n");
					await chmod(shut, 0o000);
					try {
						for (const act of [
							() => runtime.readFile(join(shut, "f"), MUCH),
							() => runtime.saveFile(join(shut, "f"), bytes("x"), null),
						])
							await expect(act()).rejects.toMatchObject({ code: "EACCES" });
					} finally {
						await chmod(shut, 0o700);
					}
					expect(await readFile(join(shut, "f"), "utf8")).toBe("one\n");
				},
			);

			it(
				"saves a file in a folder it may not write to",
				needs(lacksPermissions),
				async () => {
					const path = join(scratch, "f");
					await writeFile(path, "one\n");
					await chmod(scratch, 0o500);
					try {
						expect(
							(await runtime.saveFile(path, bytes("two\n"), version("one\n")))
								.kind,
						).toBe("written");
					} finally {
						await chmod(scratch, 0o700);
					}
					expect(await readFile(path, "utf8")).toBe("two\n");
					expect(await readdir(scratch)).toEqual(["f"]);
				},
			);
		});

		describe("reading", () => {
			it("names the machine and counts what has been run on it", async () => {
				// Reach the machine first. What a runtime asks a machine it has
				// not spoken to yet — its `$HOME`, its login environment — is
				// counted too, because those are round trips and a reading that
				// hid them would under-report what DevHub costs a host. They
				// happen once, so the count is taken after they have.
				await run(runtime, ["/bin/echo", "x"]);
				const before = runtime.reading();
				expect(before.id).toBe(runtime.id);
				await run(runtime, ["/bin/echo", "x"]);
				const after = runtime.reading();
				expect(after.execsLastMinute).toBe(before.execsLastMinute + 1);
				expect(after.reconcileIntervalMs).toBe(
					runtime.cadence.reconcileIntervalMs,
				);
			});
		});
	});
}
