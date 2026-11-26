import { describe, expect, it } from "vitest";
import { quickArgs, relatedIds, relatedPrompt } from "./quickAsk.js";

const candidates = [
	{ id: 3, taskId: 1, title: "本番DB" },
	{ id: 7, taskId: 2, title: "リリース日" },
];

describe("the quick_text step", () => {
	it("runs Claude in print mode and Codex with exec, each after the profile's own model and effort", () => {
		expect(
			quickArgs(
				{
					kind: "claude",
					command: "claude",
					args: ["--model", "haiku"],
					env: {},
				},
				"q",
			),
		).toEqual(["--model", "haiku", "-p", "q"]);
		expect(
			quickArgs(
				{
					kind: "codex",
					command: "codex",
					args: ["-m", "gpt-6-luna", "-c", "model_reasoning_effort=low"],
					env: {},
				},
				"q",
			),
		).toEqual([
			"-m",
			"gpt-6-luna",
			"-c",
			"model_reasoning_effort=low",
			"exec",
			"--skip-git-repo-check",
			"q",
		]);
		expect(
			quickArgs({ kind: "cursor", command: "x", args: [], env: {} }, "q"),
		).toBeUndefined();
	});

	it("asks with the answer and every candidate, and reads back only candidates' ids", () => {
		const prompt = relatedPrompt(
			{ id: 1, title: "移行", text: "月曜に" },
			candidates,
		);
		expect(prompt).toContain("月曜に");
		expect(prompt).toContain("7: task 2 「リリース日」");
		expect(relatedIds("7, 99", candidates)).toEqual([7]);
		expect(relatedIds("NONE", candidates)).toEqual([]);
		expect(relatedIds("I am not sure", candidates)).toBeUndefined();
	});
});
