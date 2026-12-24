import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { textAt, trackedFiles } from "../../../model/documents.testKit.js";
import {
	relativeImports,
	sourceFiles,
} from "../../../model/sourceImports.testKit.js";
import { isTestSupport } from "../../../model/testSupport.testKit.js";
import {
	documentTexts,
	refusalOf,
	textsOf,
	writtenLines,
} from "./writtenLines.testKit.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Why the lines of `text` are refused, one of each that is. */
async function refusals(text: string): Promise<string[]> {
	const found = await Promise.all(writtenLines(text).map(refusalOf));
	return found.filter((one) => one !== undefined);
}

describe("the lines DevHub writes for whoever runs them", () => {
	it("are each taken as they stand, the placeholders filled in", async () => {
		const refused: string[] = [];
		let read = 0;
		for (const path of sourceFiles().filter((one) => !isTestSupport(one)))
			for (const { at, text } of textsOf(
				path,
				readFileSync(join(SRC, path), "utf8"),
			))
				for (const written of writtenLines(text)) {
					read += 1;
					const why = await refusalOf(written);
					if (why !== undefined)
						refused.push(`${path}:${String(at)} ${written.line} — ${why}`);
				}
		expect(refused).toEqual([]);
		// The texts are read at all.
		expect(read).toBeGreaterThan(500);
	}, 60_000);

	it("are each taken as the documents write them", async () => {
		const refused: string[] = [];
		let read = 0;
		for (const path of trackedFiles().filter((one) =>
			/^docs\/[^/]+\.md$/u.test(one),
		))
			for (const { at, text } of documentTexts(textAt(path)))
				for (const { line } of writtenLines(text)) {
					read += 1;
					const why = await refusalOf({ line, typed: false });
					if (why !== undefined)
						refused.push(`${path}:${String(at)} ${line} — ${why}`);
				}
		expect(refused).toEqual([]);
		// The documents are read at all.
		expect(read).toBeGreaterThan(500);
	}, 60_000);

	it("are read out of a document's code, each command of a block apart", () => {
		expect(
			documentTexts(
				[
					"agent new is said, `task",
					"list` is code.",
					"",
					"```sh",
					"devhub --tell task new --title T \\",
					"    [--issue URL]   # %12",
					"devhub --tell task show T | task list",
					"gh issue list",
					"```",
				].join("\n"),
			),
		).toEqual([
			{ at: 5, text: "`devhub --tell task new --title T [--issue URL]`" },
			{ at: 7, text: "`devhub --tell task show T`" },
			{ at: 7, text: "`devhub --tell task list`" },
			{ at: 1, text: "`task list`" },
		]);
	});

	it("are one or more of `(a|b)...`, and take what `,...` may be given again", async () => {
		expect(
			await refusals("devhub --tell trouble edit N (--title T|--body TEXT)..."),
		).toEqual([]);
		expect(await refusals("devhub --tell task deps set T=T2,...")).toEqual([]);
		expect(
			await refusals("task new … (--issue <URL>|--nowhere <x>) を使う"),
		).toEqual(["task new has no --nowhere"]);
	});

	it("are refused for what a start asks for and they leave out", async () => {
		const assign =
			"issue assign <その Issue の URL> --task T --primary --branch <ブランチ> --worktree-name <フォルダ名> --name <名前> --profile <id> --action issue_assignment";
		expect(await refusals(`${assign} --managed で始める`)).toEqual([]);
		expect(await refusals(`${assign} で始める`)).toEqual([
			expect.stringContaining("--managed か --unmanaged を付けてください"),
		]);
		expect(
			await refusals(
				"agent new --workspace <w> --task T --name <名前> --profile <id> --managed で始める",
			),
		).toEqual([expect.stringContaining("--primary か --secondary")]);
		// Beside the one at work on the Issue, another comes by its pull request.
		const review = (url: string) =>
			`issue assign ${url} --task T --secondary --branch <ブランチ> --worktree-name <フォルダ名> --name <名前> --profile <id> --action none --managed で始める`;
		expect(await refusals(review("<PR の URL>"))).toEqual([]);
		expect(await refusals(review("<Issue の URL>"))).toEqual([
			expect.stringContaining("already has an agent"),
		]);
		// Either of `a|b` is one to type.
		expect(
			await refusals(
				"agent new --workspace <w> --name <n> --profile <p> --managed|--unmanaged を使う",
			),
		).toEqual([
			expect.stringContaining("--managed には --task <t> を付けてください"),
		]);
	});

	it("are given to every verb that says itself what is missing", () => {
		// A file more here is a verb more for the kit's `STARTING`.
		expect(
			sourceFiles()
				.filter(
					(path) =>
						!isTestSupport(path) &&
						relativeImports(path).includes("main/cli/tell/missing.js"),
				)
				.sort(),
		).toEqual([
			"main/cli/tell/verbs/agentStart.ts",
			"main/cli/tell/verbs/issue.ts",
			"main/cli/tell/verbs/orchestrator.ts",
			"main/cli/tell/verbs/workspace.ts",
		]);
	});

	it("are refused for a verb or an option there is none of, in a part of a line too", async () => {
		expect(await refusals("'devhub --tell browser wait --load' waits")).toEqual(
			[expect.stringContaining('"wait" ではなく')],
		);
		expect(await refusals("task new … --nowhere <x> で作る")).toEqual([
			"task new has no --nowhere",
		]);
		expect(await refusals("task list --all を使う")).toEqual([
			"task list has no --all",
		]);
	});

	it("are whole unless a … or a bare name says otherwise", async () => {
		expect(await refusals("devhub --tell trouble new で上げる")).toHaveLength(
			1,
		);
		expect(
			await refusals(
				"devhub --tell trouble new … で上げる。trouble new が作り、task new --issue は Issue を付ける。task new … --issue <URL> でもよい",
			),
		).toEqual([]);
	});

	it("are in quotes in an English sentence, whose own words are none", () => {
		expect(
			writtenLines("agent new needs a name; run 'task list' first"),
		).toEqual([{ line: "task list", typed: false }]);
	});
});
