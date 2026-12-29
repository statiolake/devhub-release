/**
 * How an OpenCode Agent is started on a session: the terminal's own
 * `--session`, `acp` (which takes none) for a GUI Agent, and a rewind's cut,
 * which `OPENCODE_FORK_SCRIPT` makes with OpenCode's server before `acp`
 * starts — run here against stand-ins for `opencode` and `curl` that answer
 * as opencode 1.19.6's server did (`fixtures/README.md`).
 */

import { sessionId } from "../../../../model/ids.js";
import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { guiAgentCli } from "../hostCommand.js";
import { resumeArgs, resumedSession, withSession } from "../sessionArgs.js";
import {
	isForkWord,
	OPENCODE_FORK_ARG,
	OPENCODE_FORK_SCRIPT,
} from "./launch.js";

const run = promisify(execFile);

const PROFILE = {
	kind: "opencode" as const,
	command: "opencode",
	args: ["--pure"],
	env: new Map<string, string>(),
};

describe("an OpenCode Agent's session on its command line", () => {
	it("goes on with a session in the terminal with --session", () => {
		const args = withSession(
			{ kind: "opencode", args: PROFILE.args },
			resumeArgs("opencode", sessionId("ses_A1")),
		);
		expect(args).toEqual(["--pure", "--session", "ses_A1"]);
		expect(resumedSession({ kind: "opencode", args })).toBe("ses_A1");
		// One session at a time: an older pick is taken out.
		expect(
			withSession(
				{
					kind: "opencode",
					args: ["--session", "ses_A1", "--continue", "--pure"],
				},
				resumeArgs("opencode", sessionId("ses_B2")),
			),
		).toEqual(["--pure", "--session", "ses_B2"]);
	});

	it("starts acp without it, the adapter naming the session in the handshake", () => {
		expect(
			guiAgentCli(
				PROFILE,
				{ env: {} },
				resumeArgs("opencode", sessionId("ses_A1")),
			),
		).toMatchObject({ file: "opencode", args: ["acp", "--pure"] });
	});

	it("cuts a rewound session before acp starts", () => {
		const cli = guiAgentCli(PROFILE, { env: {} }, [
			OPENCODE_FORK_ARG,
			"ses_A1",
			"reply:msg_R1",
		]);
		expect(cli).toMatchObject({
			file: "/bin/sh",
			args: [
				"-c",
				OPENCODE_FORK_SCRIPT,
				"devhub-opencode-fork",
				"opencode",
				"ses_A1",
				"reply:msg_R1",
				"--pure",
			],
		});
		expect(() =>
			guiAgentCli(PROFILE, { env: {} }, [
				OPENCODE_FORK_ARG,
				"ses_A1",
				"reply:$(rm -rf ~)",
			]),
		).toThrow(/not an OpenCode session and message/);
	});
});

describe("the cut of a rewind (OPENCODE_FORK_SCRIPT)", () => {
	let dir: string;

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "devhub-opencode-fork-"));
		// `opencode serve` says where it listens and stays up; `acp` says what it was given.
		await writeFile(
			join(dir, "opencode"),
			`#!/bin/sh
case $1 in
serve) printf '%s' "$OPENCODE_SERVER_PASSWORD" >"${dir}/password"; echo "opencode server listening on http://127.0.0.1:4096"; exec sleep 30 ;;
acp) shift; echo "acp $*" ;;
esac
`,
		);
		// The server's answers, as opencode 1.19.6 gave them; every call recorded.
		await writeFile(
			join(dir, "curl"),
			`#!/bin/sh
printf '%s\\n' "$*" >>"${dir}/calls"
cat >>"${dir}/config"
case "$*" in
*/session/ses_A1/message/msg_R1*) echo '{"info":{"id":"msg_R1","sessionID":"ses_A1","role":"assistant","parentID":"msg_U1"},"parts":[]}' ;;
*/session/ses_A1/fork*) echo '{"id":"ses_F1","slug":"brave-star","title":"t (fork #1)"}' ;;
*) exit 22 ;;
esac
`,
		);
		await chmod(join(dir, "opencode"), 0o755);
		await chmod(join(dir, "curl"), 0o755);
	});

	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	async function cut(message: string): Promise<string[]> {
		const { stdout } = await run(
			"/bin/sh",
			[
				"-c",
				OPENCODE_FORK_SCRIPT,
				"devhub-opencode-fork",
				join(dir, "opencode"),
				"ses_A1",
				message,
				"--pure",
			],
			{ env: { ...process.env, PATH: `${dir}:${process.env["PATH"] ?? ""}` } },
		);
		return stdout.trimEnd().split("\n");
	}

	it("forks at the message a reply answered, says the fork, then runs acp", async () => {
		expect(await cut("reply:msg_R1")).toEqual([
			'{"type":"devhub_forked","session":"ses_F1"}',
			"acp --pure",
		]);
		const calls = await readFile(join(dir, "calls"), "utf8");
		expect(calls).toContain('{"messageID":"msg_U1"}');
		// The server's password is its own, and never in an argv.
		const password = await readFile(join(dir, "password"), "utf8");
		expect(password).toMatch(/^[0-9a-f]{32}$/);
		expect(calls).not.toContain(password);
		expect(await readFile(join(dir, "config"), "utf8")).toContain(
			`user = "opencode:${password}"`,
		);
	});

	it("forks at the person's own message when it is named", async () => {
		expect(await cut("user:msg_U1")).toEqual([
			'{"type":"devhub_forked","session":"ses_F1"}',
			"acp --pure",
		]);
		const calls = await readFile(join(dir, "calls"), "utf8");
		expect(calls).not.toContain("/message/");
	});

	it("says why there is no fork, and runs acp all the same", async () => {
		expect(await cut("reply:msg_gone")).toEqual([
			'{"type":"devhub_fork_failed","reason":"OpenCode did not say which message of the session the reply answered"}',
			"acp --pure",
		]);
	});
});

it("cuts OpenCode's session only at a message's name", () => {
	expect(isForkWord("user:msg_a1")).toBe(true);
	expect(isForkWord("reply:msg_a1")).toBe(true);
	expect(isForkWord("reply:$(true)")).toBe(false);
	expect(isForkWord("msg_a1")).toBe(false);
});
