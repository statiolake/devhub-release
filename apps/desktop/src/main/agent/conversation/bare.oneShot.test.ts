import { describe, expect, it } from "vitest";
import {
	CLAUDE_BARE_FLAGS,
	isOneShotKind,
	oneShotArgs,
	oneShotReply,
	type OneShotExit,
} from "./bare.js";

const exit = (stdout: string, code = 0, stderr = ""): OneShotExit => ({
	stdout,
	stderr,
	code,
	signal: null,
});

describe("a bare profile's one-shot run", () => {
	it("is Claude's and Codex's only", () => {
		expect(isOneShotKind("claude")).toBe(true);
		expect(isOneShotKind("codex")).toBe(true);
		for (const kind of ["opencode", "cursor", "acp"])
			expect(isOneShotKind(kind)).toBe(false);
	});

	it("runs Claude as -p with the bare flags, the profile's arguments first, the question on stdin", () => {
		const args = oneShotArgs("claude", ["--model", "haiku"], "/x/i.md");
		expect(args).toEqual([
			"--model",
			"haiku",
			...CLAUDE_BARE_FLAGS,
			"-p",
			"--output-format",
			"json",
		]);
	});

	it("runs Codex as exec --json reading stdin, with the bare thread's sandbox, policy and overrides", () => {
		const args = oneShotArgs("codex", ["-m", "gpt-luna"], "/x/i.md");
		expect(args.slice(0, 3)).toEqual(["-m", "gpt-luna", "exec"]);
		expect(args.at(-1)).toBe("-");
		expect(args).toContain("--skip-git-repo-check");
		expect(args).toContain("--json");
		expect(args).toContain("--ignore-user-config");
		expect(args.join(" ")).toContain("--sandbox read-only");
		expect(args).toContain('approval_policy="never"');
		expect(args).toContain('model_instructions_file="/x/i.md"');
		expect(args).toContain("features.shell_tool=false");
		expect(args).toContain("project_doc_max_bytes=0");
	});

	it("reads Claude's result object", () => {
		expect(
			oneShotReply(
				"claude",
				exit(
					JSON.stringify({
						type: "result",
						subtype: "success",
						is_error: false,
						result: " YES \n",
						session_id: "0b1c",
					}),
				),
			),
		).toEqual({ text: "YES", session: "0b1c" });
	});

	it("fails on Claude's error result, with its words and its exit", () => {
		expect(() =>
			oneShotReply(
				"claude",
				exit(
					JSON.stringify({
						type: "result",
						subtype: "error_during_execution",
						is_error: true,
						result: "Not logged in",
					}),
					1,
				),
			),
		).toThrow(/error_during_execution: Not logged in\) \(exit code 1\)/u);
	});

	it("fails on Claude output that is no result, quoting stderr", () => {
		expect(() =>
			oneShotReply("claude", exit("", 2, "unknown option --tools")),
		).toThrow(
			"claude failed before writing a result (exit code 2): unknown option --tools",
		);
	});

	it("reads Codex's last agent message and its thread", () => {
		const lines = [
			{ type: "thread.started", thread_id: "019a-thread" },
			{ type: "turn.started" },
			{ type: "item.completed", item: { type: "reasoning", text: "hm" } },
			{ type: "item.completed", item: { type: "agent_message", text: "NONE" } },
			{ type: "turn.completed", usage: { input_tokens: 10 } },
		];
		expect(
			oneShotReply(
				"codex",
				exit(
					`not json\n${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
				),
			),
		).toEqual({ text: "NONE", session: "019a-thread" });
	});

	it("fails on Codex's failed turn, in its words", () => {
		const lines = [
			{ type: "thread.started", thread_id: "t" },
			{ type: "turn.failed", error: { message: "usage limit reached" } },
		];
		expect(() =>
			oneShotReply(
				"codex",
				exit(lines.map((line) => JSON.stringify(line)).join("\n"), 1),
			),
		).toThrow("codex failed: usage limit reached (exit code 1)");
	});

	it("answers through Codex's passing errors (a reconnect) once its turn completed", () => {
		const lines = [
			{ type: "thread.started", thread_id: "t" },
			{ type: "error", message: "Reconnecting... 1/5" },
			{ type: "item.completed", item: { type: "error", message: "fallback" } },
			{ type: "item.completed", item: { type: "agent_message", text: "YES" } },
			{ type: "turn.completed" },
		];
		expect(
			oneShotReply(
				"codex",
				exit(lines.map((line) => JSON.stringify(line)).join("\n")),
			),
		).toEqual({ text: "YES", session: "t" });
	});

	it("says Codex's last error when its turn never completed", () => {
		const lines = [
			{ type: "thread.started", thread_id: "t" },
			{ type: "error", message: "Reconnecting... 5/5 (no network)" },
		];
		expect(() =>
			oneShotReply(
				"codex",
				exit(lines.map((line) => JSON.stringify(line)).join("\n"), 1),
			),
		).toThrow(
			"codex ended without completing its turn (last said: Reconnecting... 5/5 (no network)) (exit code 1)",
		);
	});

	it("fails on a Codex run that never completed its turn", () => {
		expect(() =>
			oneShotReply(
				"codex",
				exit(JSON.stringify({ type: "thread.started", thread_id: "t" })),
			),
		).toThrow("codex ended without completing its turn (exit code 0)");
	});
});
