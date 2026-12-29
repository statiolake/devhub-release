/** How a script sent to a machine is composed, and what its complaint means. */

import { describe, expect, it } from "vitest";
import { remoteScript } from "./remoteScript.js";
import { fakeRuntime, withFakeSsh } from "./sshRuntime.testKit.js";
import { Buffer } from "node:buffer";
import { OperationDeadline } from "../terminal/command.js";
import { CancellationToken } from "../terminal/ports.js";
import { errnoFromMessage } from "../../model/errnoSaid.js";

withFakeSsh();

describe("the command line ssh delivers", () => {
	it("makes every argument one word, whatever is in it", () => {
		expect(
			remoteScript({ argv: ["git", "commit", "-m", "it's a; message"] }),
		).toContain(`exec 'git' 'commit' '-m' 'it'\\''s a; message'`);
	});

	it("changes directory on the far side, not on this one", () => {
		expect(remoteScript({ argv: ["git"], cwd: "/srv/my app" })).toContain(
			`cd -P -- '/srv/my app'`,
		);
	});

	it("exports the environment rather than trusting SendEnv", () => {
		// `SendEnv` needs the far end's `AcceptEnv`, and a variable that
		// silently does not arrive is worse than one that cannot.
		const script = remoteScript({ argv: ["env"], env: { GIT_DIR: "/a b" } });
		expect(script).toContain(`export GIT_DIR='/a b'`);
		expect(script).not.toContain("SendEnv");
	});

	it("drops a variable with no value rather than exporting an empty one", () => {
		expect(
			remoteScript({ argv: ["env"], env: { GONE: undefined } }),
		).not.toContain("GONE");
	});

	it("refuses a name a shell cannot export", () => {
		expect(() => remoteScript({ argv: ["env"], env: { "a-b": "x" } })).toThrow(
			/not a name/u,
		);
	});

	it("never puts what came in on stdin into the command line", async () => {
		// The whole reason `ExecRequest` has a `stdin`: argv is world-readable
		// in `ps` on the remote as much as on this Mac.
		const runtime = fakeRuntime();
		const result = await runtime.exec({
			argv: ["/bin/cat"],
			stdin: Buffer.from("hunter2", "utf8"),
			deadline: OperationDeadline.in(10_000),
			cancel: new CancellationToken(),
			limits: {
				stdoutBytes: 1024,
				stderrBytes: 1024,
				overflow: { kind: "truncate" },
			},
		});
		expect(result.stdout.toString("utf8")).toBe("hunter2");
		expect(remoteScript({ argv: ["/bin/cat"] })).not.toContain("hunter2");
	});
});

describe("what a tool's complaint meant", () => {
	// GNU says `stat: cannot stat 'p': No such file or directory` and BSD says
	// `stat: p: No such file or directory`. The half that differs is the half
	// this does not read, which is why there is one table and not two.
	it.each([
		["stat: cannot stat '/a': No such file or directory", "ENOENT"],
		["stat: /a: No such file or directory", "ENOENT"],
		["ls: cannot open directory '/a': Permission denied", "EACCES"],
		["ls: /a: Permission denied", "EACCES"],
		["head: cannot open '/a/b' for reading: Not a directory", "ENOTDIR"],
		["head: /a/b: Not a directory", "ENOTDIR"],
		["head: error reading '/a': Is a directory", "EISDIR"],
		["rm: cannot remove '/a': Directory not empty", "ENOTEMPTY"],
		["mkdir: /a: File exists", "EEXIST"],
		["cat: /a: Too many levels of symbolic links", "ELOOP"],
		["cp: /a: No space left on device", "ENOSPC"],
	])("reads %s as %s", (message, code) => {
		expect(errnoFromMessage(message)).toBe(code);
	});

	it("keeps a message it does not recognise in its own words", () => {
		expect(errnoFromMessage("ls: something nobody has seen")).toBeUndefined();
	});

	it("hands the errno on, so a caller reads the same word on both machines", async () => {
		const runtime = fakeRuntime();
		await expect(runtime.readdir("/no/such/path/at/all")).rejects.toMatchObject(
			{ code: "ENOENT" },
		);
	});
});
