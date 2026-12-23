/**
 * Cross-backend resume, for real but offline: the Agent SDK's bundled Claude
 * Code resumes a session file in `~/.claude/projects` through `query()`
 * (`resume`), and the same session, now with what the SDK appended, is
 * resumed by Claude Code in `-p` stream-json mode, as the CLI backend runs
 * it. Each runs a local command (`/cost`), which needs no model: no request
 * leaves the machine, the key is a dummy, and the API's address is one
 * nothing listens on. A model turn across the backends needs a real key and
 * is not tested here (`docs/claude-billing.md`).
 */

import { needs } from "../../../../model/needs.testKit.js";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it } from "vitest";

const SESSION = "00000000-0000-4000-8000-00000000000a";
const FIXTURE = fileURLToPath(
	new URL("../fixtures/claude-session-file.handwritten.jsonl", import.meta.url),
);
/** The gitignored scratch root; never the OS temp directory. */
const SCRATCH_ROOT = fileURLToPath(
	new URL("../../../../../../../.spike/", import.meta.url),
);

/** The SDK's own executable, as it resolves it: its platform package. */
function bundledClaude(): string | undefined {
	const sdk = dirname(
		createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk"),
	);
	const require = createRequire(join(sdk, "package.json"));
	const suffix = process.platform === "linux" ? ["", "-musl"] : [""];
	for (const each of suffix) {
		try {
			const path = require.resolve(
				`@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}${each}/claude`,
			);
			if (existsSync(path)) return path;
		} catch {
			// not this one
		}
	}
	return undefined;
}

const scratch: string[] = [];
afterEach(() => {
	for (const directory of scratch.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

const claude = bundledClaude();

describe(
	"one session, both backends",
	needs(
		claude === undefined
			? "The Claude Agent SDK's own claude for this platform is not installed: `pnpm install` with optional dependencies."
			: undefined,
	),
	() => {
		it("is resumed by the SDK, then by the CLI, from the same ~/.claude/projects file", async () => {
			mkdirSync(SCRATCH_ROOT, { recursive: true });
			const root = mkdtempSync(join(SCRATCH_ROOT, "sdk-resume-"));
			scratch.push(root);
			const home = join(root, "home");
			const cwd = join(root, "proj");
			mkdirSync(cwd, { recursive: true });
			const project = join(
				home,
				".claude",
				"projects",
				cwd.replace(/[^a-zA-Z0-9]/gu, "-"),
			);
			mkdirSync(project, { recursive: true });
			const file = join(project, `${SESSION}.jsonl`);
			writeFileSync(
				file,
				readFileSync(FIXTURE, "utf8").replaceAll("/home/testuser/project", cwd),
			);
			const before = readFileSync(file, "utf8").split("\n").length;
			const env = {
				PATH: "/usr/bin:/bin",
				HOME: home,
				ANTHROPIC_API_KEY: "sk-ant-dummy",
				ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
			};

			async function* prompt() {
				yield {
					type: "user" as const,
					message: { role: "user" as const, content: "/cost" },
					parent_tool_use_id: null,
					session_id: "",
				};
			}
			const sessions: string[] = [];
			const q = query({
				prompt: prompt(),
				options: { cwd, env, resume: SESSION },
			});
			for await (const message of q) {
				if ("session_id" in message && typeof message.session_id === "string")
					sessions.push(message.session_id);
				if (message.type === "result") break;
			}
			q.close();
			expect(new Set(sessions)).toEqual(new Set([SESSION]));
			const after = readFileSync(file, "utf8").split("\n").length;
			expect(after).toBeGreaterThan(before);

			const out = execFileSync(
				claude!,
				[
					"-p",
					"--output-format",
					"stream-json",
					"--verbose",
					"--resume",
					SESSION,
					"/cost",
				],
				{ cwd, env, encoding: "utf8", timeout: 60_000 },
			);
			const lines = out
				.split("\n")
				.filter((line) => line.startsWith("{"))
				.map(
					(line) => JSON.parse(line) as { type: string; session_id?: string },
				);
			expect(lines.find((line) => line.type === "result")?.session_id).toBe(
				SESSION,
			);
			expect(readFileSync(file, "utf8").split("\n").length).toBeGreaterThan(
				after,
			);
		}, 120_000);
	},
);
