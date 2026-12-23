/**
 * The session files, for real, in a scratch folder; and — when Claude Code is
 * installed — the move itself, offline: a session copied into another
 * account's config dir is resumed there by `claude -p --resume`, which runs a
 * local command (`/cost`) and so needs no model, no sign-in and no network
 * (the key is a dummy, the API's address one nothing listens on).
 */

import { lacksProgram, needs } from "../../../../model/needs.testKit.js";
import { sessionId } from "../../../../model/ids.js";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { claudeProjectName } from "./sessionFiles.js";
import { localSessionFiles } from "./sessionFiles.js";

const SESSION = sessionId("00000000-0000-4000-8000-00000000000a");
const FIXTURE = fileURLToPath(
	new URL("../fixtures/claude-session-file.handwritten.jsonl", import.meta.url),
);
/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../../.spike/", import.meta.url),
);

let scratch: string | undefined;
afterEach(() => {
	if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true });
	scratch = undefined;
});

function accounts() {
	mkdirSync(SCRATCH_ROOT, { recursive: true });
	scratch = mkdtempSync(join(SCRATCH_ROOT, "accounts-"));
	const a = join(scratch, "a");
	const b = join(scratch, "b");
	const work = join(scratch, "work");
	mkdirSync(work, { recursive: true });
	const project = claudeProjectName(work);
	mkdirSync(join(a, "projects", project, SESSION, "subagents"), {
		recursive: true,
	});
	writeFileSync(
		join(a, "projects", project, `${SESSION}.jsonl`),
		readFileSync(FIXTURE, "utf8").replaceAll("/WORK", work),
	);
	writeFileSync(
		join(a, "projects", project, SESSION, "subagents", "agent-1.jsonl"),
		"{}\n",
	);
	return { a, b, work, project };
}

describe("localSessionFiles", () => {
	it("finds a session in a config dir, and copies it with what is beside it", () => {
		const { a, b, project } = accounts();
		expect(localSessionFiles.projects(b, SESSION)).toEqual([]);
		expect(localSessionFiles.modified(b, project, SESSION)).toBeUndefined();
		expect(localSessionFiles.projects(a, SESSION)).toEqual([project]);
		const found = localSessionFiles.modified(a, project, SESSION);
		localSessionFiles.copy(a, b, project, SESSION);
		expect(existsSync(join(b, "projects", project, `${SESSION}.jsonl`))).toBe(
			true,
		);
		expect(
			existsSync(
				join(b, "projects", project, SESSION, "subagents", "agent-1.jsonl"),
			),
		).toBe(true);
		// Kept where it was.
		expect(existsSync(join(a, "projects", project, `${SESSION}.jsonl`))).toBe(
			true,
		);
		expect(
			localSessionFiles.modified(b, project, SESSION),
		).toBeGreaterThanOrEqual(found!);
	});

	it("refuses a project that would be a path", () => {
		const { a, b } = accounts();
		expect(() => localSessionFiles.copy(a, b, "../up", SESSION)).toThrow();
	});

	it(
		"a session copied to another account's config dir is resumed there by Claude Code",
		{
			timeout: 90_000,
			...needs(
				lacksProgram(
					"claude",
					"`npm install --global @anthropic-ai/claude-code`",
				),
			),
		},
		() => {
			const { a, b, work, project } = accounts();
			localSessionFiles.copy(a, b, project, SESSION);
			const before = readFileSync(
				join(b, "projects", project, `${SESSION}.jsonl`),
				"utf8",
			).split("\n").length;
			const env: Record<string, string> = {};
			for (const [key, value] of Object.entries(process.env))
				if (value !== undefined && !/^(CLAUDE|ANTHROPIC)/u.test(key))
					env[key] = value;
			const out = execFileSync(
				"claude",
				[
					"-p",
					"--resume",
					SESSION,
					"--output-format",
					"stream-json",
					"--verbose",
					"/cost",
				],
				{
					cwd: work,
					encoding: "utf8",
					timeout: 60_000,
					env: {
						...env,
						CLAUDE_CONFIG_DIR: b,
						ANTHROPIC_API_KEY: "sk-ant-dummy",
						ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
					},
				},
			);
			const init = out
				.split("\n")
				.filter((line) => line.startsWith("{"))
				.map(
					(line) =>
						JSON.parse(line) as {
							type?: string;
							subtype?: string;
							session_id?: string;
						},
				)
				.find((line) => line.type === "system" && line.subtype === "init");
			expect(init?.session_id).toBe(SESSION);
			const after = readFileSync(
				join(b, "projects", project, `${SESSION}.jsonl`),
				"utf8",
			).split("\n").length;
			// Written to the copy, in the new account.
			expect(after).toBeGreaterThan(before);
		},
	);
});
