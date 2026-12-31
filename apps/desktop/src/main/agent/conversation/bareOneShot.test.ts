import type { ProgramRan } from "../../../model/endedWords.js";
import { describe, expect, it } from "vitest";
import { Refusal } from "../../../model/refusal.js";
import { oneShotArgs, oneShotReply } from "./bareOneShot.js";
import { CLAUDE_BARE_FLAGS } from "./claude/bare.js";

const exit = (stdout: string, code = 0, stderr = ""): ProgramRan => ({
	stdout,
	stderr,
	code,
	signal: null,
});

/** What Claude writes around its result where its verbose output is on. */
const AROUND = {
	init: { type: "system", subtype: "init", session_id: "0b1c", tools: [] },
	hook: { type: "system", subtype: "hook_response", stdout: "{}" },
	said: { type: "assistant", message: { content: [] }, session_id: "0b1c" },
	limits: { type: "rate_limit_event", rate_limit_info: {} },
};
const RESULT = {
	type: "result",
	subtype: "success",
	is_error: false,
	result: "YES",
	session_id: "0b1c",
};
const YES = { text: "YES", sessionId: "0b1c" };

const refusalOf = (read: () => unknown): Refusal => {
	try {
		read();
	} catch (error: unknown) {
		if (error instanceof Refusal) return error;
		throw error;
	}
	throw new Error("it was read");
};

describe("a bare profile's one-shot run", () => {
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
		).toEqual({ text: "YES", sessionId: "0b1c" });
	});

	it("reads Claude's result out of the array of every message (its verbose output)", () => {
		const { init, hook, said, limits } = AROUND;
		expect(
			oneShotReply(
				"claude",
				exit(JSON.stringify([hook, init, said, limits, RESULT])),
			),
		).toEqual(YES);
	});

	it("reads Claude's result among lines of others, last or not", () => {
		const { init, limits } = AROUND;
		const lines = [init, RESULT, limits].map((line) => JSON.stringify(line));
		expect(
			oneShotReply("claude", exit(`a wrapper's note\n${lines.join("\n")}\n`)),
		).toEqual(YES);
	});

	it("takes Claude's last result, whatever its subtype and further fields", () => {
		expect(
			oneShotReply(
				"claude",
				exit(
					JSON.stringify([
						{ ...RESULT, result: "NO" },
						{ ...RESULT, subtype: "not_known_yet", more: { of: "it" } },
					]),
				),
			),
		).toEqual(YES);
	});

	it("fails on an error result in the array, with the errors it lists", () => {
		expect(() =>
			oneShotReply(
				"claude",
				exit(
					JSON.stringify([
						AROUND.init,
						{
							type: "result",
							subtype: "error_max_turns",
							is_error: true,
							errors: ["Reached the limit of 1 turn"],
						},
					]),
					1,
				),
			),
		).toThrow(
			"claude answered with an error (error_max_turns: Reached the limit of 1 turn) (exit code 1)",
		);
	});

	it("says what Claude wrote in place of a result, without secrets, and what to do", () => {
		const refused = refusalOf(() =>
			oneShotReply(
				"claude",
				exit(
					JSON.stringify([
						{ ...AROUND.init, apiKey: "not-for-a-log" },
						AROUND.said,
						AROUND.said,
						{ text: "x".repeat(500) },
					]),
				),
			),
		);
		expect(refused.message).toMatch(/^claude wrote no result \(exit code 0\)/u);
		expect(refused.message).toContain(
			"It wrote these messages: system/init, assistant, no type.",
		);
		expect(refused.message).toContain("update the CLI");
		expect(refused.message).toContain(
			'Its output starts: [{"type":"system","subtype":"init"',
		);
		expect(refused.message).not.toContain("not-for-a-log");
		expect(refused.message).not.toContain("x".repeat(200));
		expect(refused.shown).toContain(
			"Claude Code の出力に答えが見つかりませんでした",
		);
	});

	it("says so when Claude wrote no JSON, or nothing", () => {
		expect(() => oneShotReply("claude", exit("Welcome!\n"))).toThrow(
			/It wrote no JSON message\. .*Its output starts: Welcome!$/u,
		);
		expect(() => oneShotReply("claude", exit(""))).toThrow(
			"claude wrote no result (exit code 0). It wrote nothing on stdout.",
		);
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
		).toEqual({ text: "NONE", sessionId: "019a-thread" });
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
		).toEqual({ text: "YES", sessionId: "t" });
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
		).toThrow(
			"codex ended without completing its turn (exit code 0). It wrote these messages: thread.started.",
		);
	});
});
