import { describe, expect, it } from "vitest";
import { ownLineOf, ownLineText, type OwnLine } from "./ownLines.js";

describe("a side question's line", () => {
	const asked = { id: "a1", question: "which file?", by: undefined, at: 5 };

	it("keeps why it was not answered under the key every journal has it under", () => {
		const own: OwnLine = {
			type: "devhub_aside",
			aside: { ...asked, outcome: { kind: "failed", reason: "できません。" } },
		};
		const line = ownLineText(own);
		expect(JSON.parse(line)).toEqual({
			type: "devhub_aside",
			aside: {
				id: "a1",
				question: "which file?",
				at: 5,
				outcome: { kind: "failed", why: "できません。" },
			},
		});
		expect(ownLineOf(line)).toEqual(own);
	});

	it("comes back as it was written, waiting, answered or taken away", () => {
		for (const aside of [
			null,
			{ ...asked, outcome: undefined },
			{ ...asked, outcome: { kind: "answered", answer: "a.ts" } as const },
		]) {
			const own: OwnLine = { type: "devhub_aside", aside };
			expect(ownLineOf(ownLineText(own))).toEqual(own);
		}
	});
});
