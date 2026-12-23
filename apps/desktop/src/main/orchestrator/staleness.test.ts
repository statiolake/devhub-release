import type { KnownItem } from "../../model/github.js";
import { knownItem } from "../../model/github.testKit.js";
import { describe, expect, it } from "vitest";
import { staleReasons, staleWords } from "./staleness.js";

const PR = "https://github.com/acme/pay/pull/12";
const ISSUE = "https://github.com/acme/pay/issues/3";

function items(
	read: Record<string, KnownItem>,
): (key: string) => KnownItem | undefined {
	return (key) => read[key];
}

describe("a task that may be stale", () => {
	it("is one whose linked pull request merged or closed, or whose linked Issue closed", () => {
		const reasons = staleReasons(
			[`${PR}/files`, ISSUE, "https://notion.so/x"],
			items({
				[PR]: knownItem(PR, { state: "merged" }),
				[ISSUE]: knownItem(ISSUE, { state: "closed" }),
			}),
		);
		expect(reasons.map(staleWords)).toEqual([
			"PR acme/pay#12 はマージ済み",
			"Issue acme/pay#3 はクローズ済み",
		]);
		expect(
			staleReasons(
				[PR],
				items({ [PR]: knownItem(PR, { state: "closed" }) }),
			).map(staleWords),
		).toEqual(["PR acme/pay#12 はクローズ済み"]);
	});

	it("is not one whose links are open, or not read", () => {
		expect(
			staleReasons(
				[PR, ISSUE],
				items({ [PR]: knownItem(PR, { state: "open" }) }),
			),
		).toEqual([]);
		// The same item linked twice is one reason.
		expect(
			staleReasons(
				[PR, `${PR}#discussion`],
				items({ [PR]: knownItem(PR, { state: "merged" }) }),
			),
		).toHaveLength(1);
	});
});
