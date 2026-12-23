import { describe, expect, it } from "vitest";
import { boardsOf, restSummaryOf } from "./githubItemParts.js";

const card = (
	number: number,
	title: string,
	status?: { name: string; color?: string },
) => ({
	project: { number, title, owner: { login: "acme" } },
	status: status ?? null,
});

describe("the Projects an item is on", () => {
	it("are read with the lane and its colour", () => {
		const read = boardsOf({
			projectItems: {
				nodes: [
					card(3, "DevHub Roadmap", { name: "In Review", color: "yellow" }),
					card(4, "Triage"),
				],
			},
		});
		expect(read).toEqual({
			boards: [
				{
					ref: "acme/3",
					title: "DevHub Roadmap",
					lane: "In Review",
					color: "yellow",
				},
				{ ref: "acme/4", title: "Triage", lane: null },
			],
		});
	});

	it.each([
		["GitHub did not answer them", {}, 0],
		["GitHub answered nothing at all", null, 0],
		[
			"the list was cut short",
			{
				projectItems: {
					pageInfo: { hasNextPage: true },
					nodes: [card(3, "Roadmap")],
				},
			},
			1,
		],
		[
			"one is on a Project the token cannot read",
			{
				projectItems: { nodes: [card(3, "Roadmap"), { project: null }, null] },
			},
			1,
		],
	])("are not known to be all where %s", (_, item, known) => {
		const read = boardsOf(item);
		expect(read.boardsUnread).toBe("partial");
		expect(read.boards).toHaveLength(known);
	});
});

describe("how an item stands, as REST says it", () => {
	const item = (over: Record<string, unknown>) =>
		restSummaryOf({ node_id: "N", title: "Tidy", state: "open", ...over });

	it("tells the four states apart", () => {
		expect(item({})?.state).toBe("open");
		expect(item({ draft: true })?.state).toBe("draft");
		expect(item({ state: "closed", draft: true })?.state).toBe("closed");
		expect(
			item({ state: "closed", merged_at: "2026-01-01T00:00:00Z" })?.state,
		).toBe("merged");
	});

	it("says why an Issue was closed, where GitHub gives a reason that ends it", () => {
		expect(
			item({ state: "closed", state_reason: "not_planned" })?.stateReason,
		).toBe("not_planned");
		expect(item({ state_reason: "reopened" })).toEqual({
			nodeId: "N",
			title: "Tidy",
			state: "open",
		});
	});

	it("is nothing for an answer that is not an item", () => {
		expect(restSummaryOf(null)).toBeUndefined();
		expect(restSummaryOf({ message: "Not Found" })).toBeUndefined();
	});
});
