import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { quickArgs, quickAsk, relatedIds, relatedPrompt } from "./quickAsk.js";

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
					secrets: {},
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
					secrets: {},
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
			quickArgs(
				{ kind: "cursor", command: "x", args: [], env: {}, secrets: {} },
				"q",
			),
		).toBeUndefined();
	});

	it("asks with the answer and every candidate, and reads back only candidates' ids", () => {
		const prompt = relatedPrompt(
			{ id: 1, title: "移行", text: "月曜に" },
			candidates,
		);
		expect(prompt).toContain("月曜に");
		expect(prompt).toContain("!7: %2 「リリース日」");
		expect(relatedIds("7, 99", candidates)).toEqual([7]);
		expect(relatedIds("NONE", candidates)).toEqual([]);
		expect(relatedIds("I am not sure", candidates)).toBeUndefined();
	});

	it("gives the program its profile's secrets from where they are, read just before it starts", async () => {
		const scratch = mkdtempSync(join(tmpdir(), "devhub-quick-"));
		try {
			const program = join(scratch, "claude");
			writeFileSync(program, '#!/bin/sh\nprintf "%s|%s" "$K" "$*"\n', {
				mode: 0o700,
			});
			const key = join(scratch, "key");
			writeFileSync(key, "sk-test-quick\n", { mode: 0o600 });
			const answer = await quickAsk(
				{
					kind: "claude",
					command: program,
					args: [],
					env: {},
					secrets: { K: { kind: "file", path: key } },
				},
				"q",
				{ PATH: process.env.PATH },
				scratch,
			);
			expect(answer).toBe("sk-test-quick|-p q");
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});
});
