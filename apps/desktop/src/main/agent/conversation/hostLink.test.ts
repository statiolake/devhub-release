/** The host and its link (`hostLink.suite.ts`), on this machine. */

import { describe, expect, it } from "vitest";
import { LocalRuntime } from "../../runtime/local.js";
import { ORCHESTRATOR_CHARTER } from "../../orchestrator/orchestratorCharter.js";
import { argvWords } from "./hostScript.js";
import { AWKWARD_WORDS, describeHostLink } from "./hostLink.suite.js";

describe("an argv as the host is given it", () => {
	/** `argvWords` read back as the host's `sh` reads it. */
	function decode(text: string): string[] {
		const lines = text.split("\n");
		expect(lines.pop()).toBe("");
		const words: string[] = [];
		while (lines.length > 0) {
			const count = Number(lines.shift());
			expect(Number.isSafeInteger(count)).toBe(true);
			words.push(lines.splice(0, count + 1).join("\n"));
		}
		return words;
	}

	it("carries the Orchestrator's charter, and every word, whole", () => {
		expect(ORCHESTRATOR_CHARTER).toContain("\n");
		expect(decode(argvWords(AWKWARD_WORDS))).toEqual(AWKWARD_WORDS);
		expect(argvWords(["claude", "-p"])).toBe("0\nclaude\n0\n-p\n");
		expect(argvWords(["a\nb\n"])).toBe("2\na\nb\n\n");
	});

	it("refuses a NUL, which no argv can hold", () => {
		expect(() => argvWords(["a\0b"])).toThrow("NUL");
	});
});

describeHostLink("local", () => new LocalRuntime());
