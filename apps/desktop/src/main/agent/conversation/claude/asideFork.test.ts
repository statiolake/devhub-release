import { describe, expect, it } from "vitest";
import { argumentValue } from "../../../../model/cliDefaults.js";
import { inlineSettings } from "../../../../model/commandAsk.js";
import { ASIDE_EMPTY, ASIDE_NEEDS_TOOLS } from "../aside.js";
import {
	claudeAsideArgs,
	claudeAsideInput,
	claudeAsideOutcome,
	claudeAsideRan,
	claudeAsideUse,
} from "./asideFork.js";

const RUNS_ON = { model: undefined, effort: undefined };

const exit = (lines: readonly object[], stderr = "", code = 0) => ({
	stdout: lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
	stderr,
	code,
	signal: null,
});

describe("the arguments of the fork that answers a side question", () => {
	it("keep the Agent's, keep no session and take one turn", () => {
		const args = claudeAsideArgs(["--permission-mode", "plan"], RUNS_ON);
		expect(args.slice(0, 2)).toEqual(["--permission-mode", "plan"]);
		expect(args).toContain("--no-session-persistence");
		expect(argumentValue(args, "--max-turns")).toBe("1");
		// Taking tools off the list would lose the cached start of the request.
		expect(args).not.toContain("--tools");
		expect(args).not.toContain("--disallowedTools");
	});

	it("refuse every tool by a hook, beside the settings and hooks the profile has", () => {
		const mine = { matcher: "Bash", hooks: [] };
		const args = claudeAsideArgs(
			[
				"--settings",
				JSON.stringify({
					theme: "dark",
					hooks: { PreToolUse: [mine], Stop: [] },
				}),
			],
			RUNS_ON,
		);
		expect(args.filter((arg) => arg === "--settings")).toHaveLength(1);
		const settings = inlineSettings(args) as {
			theme: string;
			hooks: { PreToolUse: { matcher: string; hooks: object[] }[]; Stop: [] };
		};
		expect(settings.theme).toBe("dark");
		expect(settings.hooks.Stop).toEqual([]);
		expect(settings.hooks.PreToolUse[0]).toEqual(mine);
		expect(settings.hooks.PreToolUse[1]!.matcher).toBe("*");
		expect(JSON.stringify(settings.hooks.PreToolUse[1])).toContain("exit 2");
	});

	it("run on what the session runs on now, not on what the profile started it with", () => {
		const args = claudeAsideArgs(["--model", "opus", "--effort", "low"], {
			model: "sonnet",
			effort: "high",
		});
		expect(argumentValue(args, "--model")).toBe("sonnet");
		expect(argumentValue(args, "--effort")).toBe("high");
	});

	it("are refused, with what to do, for a profile whose settings are a file", () => {
		expect(() =>
			claudeAsideArgs(["--settings", "/home/user/settings.json"], RUNS_ON),
		).toThrow(/settings file/u);
	});
});

describe("what the fork is given and what it says", () => {
	it("is one line of its input", () => {
		const input = claudeAsideInput("a\nb");
		expect(input.trimEnd()).not.toContain("\n");
		expect(JSON.parse(input)).toMatchObject({
			type: "user",
			message: { content: [{ type: "text", text: "a\nb" }] },
		});
	});

	it("is the answer of its last result", () => {
		expect(
			claudeAsideOutcome(
				exit([
					{ type: "assistant" },
					{ type: "result", subtype: "success", result: " config.toml\n" },
				]),
			),
		).toEqual({ kind: "answered", answer: "config.toml" });
	});

	const why = (outcome: ReturnType<typeof claudeAsideOutcome>) =>
		outcome.kind === "failed" ? outcome.reason : undefined;

	it("says a question that needed a tool did", () => {
		expect(
			claudeAsideOutcome(
				exit([{ type: "result", subtype: "error_max_turns", is_error: true }]),
			),
		).toEqual({ kind: "failed", reason: ASIDE_NEEDS_TOOLS });
	});

	it("says an answer of no words is none", () => {
		expect(
			claudeAsideOutcome(exit([{ type: "result", result: "  " }])),
		).toEqual({ kind: "failed", reason: ASIDE_EMPTY });
	});

	it("says a failure in the CLI's words, from its result or else its stderr", () => {
		expect(
			why(
				claudeAsideOutcome(
					exit([{ type: "result", is_error: true, result: "Not logged in" }]),
				),
			),
		).toContain("Not logged in");
		expect(why(claudeAsideOutcome(exit([], "no such session", 1)))).toContain(
			"no such session",
		);
		expect(why(claudeAsideOutcome(exit([])))).toContain("もう一度");
	});

	it("says that the credit is gone, and what to do", () => {
		const said = why(
			claudeAsideOutcome(
				exit([
					{
						type: "assistant",
						error: "billing_error",
						message: {
							content: [{ type: "text", text: "Credit balance is too low" }],
						},
					},
					{
						type: "result",
						is_error: true,
						result: "Credit balance is too low",
					},
				]),
			),
		);
		expect(said).toContain("クレジットの残高が不足");
		expect(said).toContain("もう一度聞く");
	});
});

describe("what a side question used", () => {
	const lines = (...of: readonly object[]) => exit(of).stdout;
	const answer = {
		type: "assistant",
		message: {
			id: "m1",
			model: "claude-opus-5-6",
			usage: { input_tokens: 3, output_tokens: 1, cache_read_input_tokens: 9 },
		},
	};

	it("is its result's, never the totals it goes on from, on the answer's model", () => {
		expect(
			claudeAsideUse(
				lines(answer, {
					type: "result",
					subtype: "error_max_turns",
					usage: {
						input_tokens: 3,
						output_tokens: 40,
						cache_read_input_tokens: 9,
						cache_creation_input_tokens: 5,
						cache_creation: { ephemeral_1h_input_tokens: 5 },
						speed: "fast",
					},
					modelUsage: { "claude-opus-5-6": { inputTokens: 90_000 } },
				}),
			),
		).toEqual({
			model: "claude-opus-5-6",
			counts: {
				input: 3,
				output: 40,
				cacheRead: 9,
				cacheWrite5m: 0,
				cacheWrite1h: 5,
			},
			fast: true,
		});
	});

	it("is the answer's own when the run was stopped before its result", () => {
		expect(claudeAsideUse(`${lines(answer)}{"type":"assis`)).toMatchObject({
			model: "claude-opus-5-6",
			counts: { input: 3, output: 1, cacheRead: 9 },
		});
	});

	it("is on the one model its result names when no answer came before it", () => {
		expect(
			claudeAsideUse(
				lines({
					type: "result",
					usage: { input_tokens: 3 },
					modelUsage: { "claude-opus-5-6": {} },
				}),
			),
		).toMatchObject({ model: "claude-opus-5-6", counts: { input: 3 } });
	});

	it("is unknown when nothing says it", () => {
		expect(claudeAsideUse("")).toBeUndefined();
		expect(
			claudeAsideUse(
				lines(
					{ type: "assistant", message: { model: "<synthetic>", usage: {} } },
					{ type: "result", is_error: true, usage: { input_tokens: 0 } },
				),
			),
		).toBeUndefined();
	});

	it("says when the API refused it for want of credit, and only then", () => {
		const refused = (error: string, text: string) =>
			claudeAsideRan(
				lines({
					type: "assistant",
					error,
					message: { model: "<synthetic>", content: [{ type: "text", text }] },
				}),
			);
		expect(refused("billing_error", "Credit balance is too low")).toEqual({
			used: undefined,
			creditRefused: true,
		});
		expect(
			refused("rate_limit", "Credit balance is too low").creditRefused,
		).toBe(false);
		expect(claudeAsideRan(lines(answer))).toMatchObject({
			used: { model: "claude-opus-5-6" },
			creditRefused: false,
		});
	});
});
