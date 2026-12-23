import { describe, expect, it } from "vitest";
import { knownItem, checksOf, pullState } from "../../model/github.testKit.js";
import type { KnownItem, PullSummary } from "../../model/github.js";
import type { ItemKnown } from "../shell/githubItemKeeper.js";
import type { PullReading } from "./githubReading.js";
import { itemAhead, type DatedReading } from "./itemAhead.js";

const ASKED = 1_000;

const ITEM = knownItem("https://github.com/acme/app/pull/9", {
	title: "Tidy",
	state: "draft",
	assignees: ["me"],
	boards: [{ ref: "acme/7", lane: "Todo" }],
	boardsUnread: "partial",
});

const over = (known: ItemKnown, item: KnownItem = ITEM, askedAt = ASKED) =>
	itemAhead({ read: item, askedAt }, undefined, known);

const summary = (
	at: number,
	state: KnownItem["state"],
	title = "Tidy",
): ItemKnown => ({
	summary: { at, said: { nodeId: ITEM.nodeId, title, state } },
});

describe("an item with what others learned laid over it", () => {
	it("takes each part asked later than its own reading, and no other", () => {
		const known: ItemKnown = {
			...summary(ASKED + 1, "merged", "Tidy up"),
			boards: {
				at: ASKED - 1,
				said: { boards: [{ ref: "acme/7", lane: "Done" }] },
			},
		};
		expect(over(known)).toEqual({
			...ITEM,
			title: "Tidy up",
			state: "merged",
			stateAhead: true,
		});
		expect(over(known, ITEM, ASKED + 1)).toEqual(ITEM);
	});

	it("is not another state for a draft made ready: both are open", () => {
		expect(over(summary(ASKED + 1, "open"))).toEqual({
			...ITEM,
			state: "open",
		});
	});

	it("takes its Projects only from a list of all of them, which its own then is", () => {
		const boards = [{ ref: "acme/7", lane: "Done" }];
		const laid = (said: NonNullable<ItemKnown["boards"]>["said"]) =>
			over({ boards: { at: ASKED + 1, said } });
		const { boardsUnread: _, ...whole } = ITEM;
		expect(laid({ boards })).toEqual({ ...whole, boards });
		expect(laid({ boards, boardsUnread: "partial" })).toEqual(ITEM);
		expect(laid({ boards: [], boardsUnread: "unreadable" })).toEqual(ITEM);
	});

	it("loses the reason it was closed for once it is open again", () => {
		const closed = knownItem("https://github.com/acme/app/issues/8", {
			state: "closed",
			stateReason: "completed",
		});
		expect(
			over(summary(ASKED + 1, "open"), closed).stateReason,
		).toBeUndefined();
	});
});

describe("a pull request's details laid over it", () => {
	const PULL = pullState({
		unresolved: 3,
		awaiting: 2,
		checks: "pending",
		head: "aaa",
		commentMarkers: [],
	});
	const details = (
		askedAt: number,
		state: KnownItem["state"] = "open",
	): DatedReading<PullReading> => ({
		read: { nodeId: ITEM.nodeId, item: ITEM, state, pull: PULL },
		askedAt,
	});
	const said = (over: Partial<PullSummary> = {}): PullSummary => ({
		conversations: { unresolved: 3, uncounted: 0 },
		review: "approved",
		checks: checksOf("failing"),
		head: "bbb",
		...over,
	});
	const ahead = (one: PullSummary) =>
		itemAhead({ read: ITEM, askedAt: ASKED }, details(ASKED), {
			pull: { at: ASKED + 1, said: one },
		}).pull;

	it("say its state where they were asked no earlier than it, and nothing newer is known", () => {
		const state = (askedAt: number, known: ItemKnown = {}) =>
			itemAhead(
				{ read: ITEM, askedAt: ASKED },
				details(askedAt, "closed"),
				known,
			).state;
		expect(state(ASKED + 5)).toBe("closed");
		expect(state(ASKED - 5)).toBe("draft");
		expect(state(ASKED + 5, summary(ASKED + 3, "open"))).toBe("closed");
		expect(state(ASKED + 5, summary(ASKED + 9, "merged"))).toBe("merged");
	});

	it("are absent while not read, whatever the others learned of them", () => {
		expect(
			over({ pull: { at: ASKED + 1, said: said() } }).pull,
		).toBeUndefined();
	});

	it("take the review and the verdict with the commit it is of", () => {
		expect(ahead(said())).toMatchObject({
			review: "approved",
			checks: { state: "failing" },
			head: "bbb",
			conversations: { unresolved: 3 },
			awaiting: 2,
		});
	});

	it("keep their own verdict where the commit of the other was not said", () => {
		const { head: _, ...one } = said();
		expect(ahead(one)).toMatchObject({
			review: "approved",
			checks: { state: "pending" },
			head: "aaa",
		});
	});

	it("count the conversations again, the ones waiting on the viewer never more than there are", () => {
		expect(
			ahead(said({ conversations: { unresolved: 1, uncounted: 0 } })),
		).toMatchObject({ conversations: { unresolved: 1 }, awaiting: 1 });
		// More than were read: whose turn the new ones are is not known yet.
		expect(
			ahead(said({ conversations: { unresolved: 5, uncounted: 0 } })),
		).toMatchObject({ conversations: { unresolved: 5 }, awaiting: 2 });
		// Not all were counted: a lower bound says nothing here.
		expect(
			ahead(said({ conversations: { unresolved: 1, uncounted: 2 } })),
		).toMatchObject({ conversations: { unresolved: 3 }, awaiting: 2 });
	});
});
