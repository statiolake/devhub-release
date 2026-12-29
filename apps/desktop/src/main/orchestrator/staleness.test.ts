import {
	type GitHubItemId,
	type KnownItem,
	linkId,
} from "../../model/github.js";
import { itemAt, knownItem } from "../../model/github.testKit.js";
import { describe, expect, it } from "vitest";
import { staleItems, staleWords } from "./staleness.js";

const PR = "https://github.com/acme/pay/pull/12";
const ISSUE = "https://github.com/acme/pay/issues/3";

function items(
	read: Record<string, KnownItem>,
): (id: GitHubItemId) => KnownItem | undefined {
	const byId = new Map(
		Object.entries(read).map(([url, one]) => [linkId(url), one]),
	);
	return (id) => byId.get(id);
}

describe("a task that may be stale", () => {
	it("is one whose linked pull request merged or closed, or whose linked Issue closed", () => {
		const stale = staleItems(
			[itemAt(`${PR}/files`), itemAt(ISSUE)],
			items({
				[PR]: knownItem(PR, { state: "merged" }),
				[ISSUE]: knownItem(ISSUE, { state: "closed" }),
			}),
		);
		expect(stale.map(staleWords)).toEqual([
			"PR acme/pay#12 はマージ済み",
			"Issue acme/pay#3 はクローズ済み",
		]);
		expect(
			staleItems(
				[itemAt(PR)],
				items({ [PR]: knownItem(PR, { state: "closed" }) }),
			).map(staleWords),
		).toEqual(["PR acme/pay#12 はクローズ済み"]);
	});

	it("is not one whose links are open, or not read", () => {
		expect(
			staleItems(
				[itemAt(PR), itemAt(ISSUE)],
				items({ [PR]: knownItem(PR, { state: "open" }) }),
			),
		).toEqual([]);
		// The same item linked twice is one of them.
		expect(
			staleItems(
				[itemAt(PR), itemAt(`${PR}#discussion`)],
				items({ [PR]: knownItem(PR, { state: "merged" }) }),
			),
		).toHaveLength(1);
	});
});
