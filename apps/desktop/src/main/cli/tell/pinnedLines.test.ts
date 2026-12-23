import { describe, expect, it } from "vitest";
import { VERB_CARDS, type CardedVerb } from "../../../model/verbCards.js";
import { parseTellArguments, TELL_USAGE } from "./command.js";
import { PINNED_LINES, pinned, shellWords } from "./pinnedLines.testKit.js";

/**
 * What `--help` says and what every verb's command lines become, word for
 * word: `pins/`. A change of either is meant, and seen in the diff of those
 * files (`vitest -u` writes them anew).
 */
describe("devhub --tell, word for word", () => {
	it("--help is as pinned", async () => {
		await expect(`${TELL_USAGE}\n`).toMatchFileSnapshot("./pins/usage.txt");
	});

	it("each pinned line is taken or refused as pinned", async () => {
		await expect(
			`${PINNED_LINES.map(pinned).join("\n\n")}\n`,
		).toMatchFileSnapshot("./pins/lines.txt");
	});

	it("the pinned lines reach every verb", () => {
		const reached = new Set(
			PINNED_LINES.map((line) => parseTellArguments(shellWords(line))).flatMap(
				(parsed) => (parsed.kind === "tell" ? [parsed.command.verb] : []),
			),
		);
		expect(
			(Object.keys(VERB_CARDS) as CardedVerb[]).filter(
				(verb) => !reached.has(verb),
			),
		).toEqual([]);
	});
});
