import { describe, expect, it } from "vitest";
import { POPUP_PAGES, popupPageOf } from "./popupPages.js";

describe("which page a popup is open on", () => {
	const agents = { id: 1 };
	const conversations = { id: 2 };

	it("is the page that sent it, by who sent it", () => {
		expect(popupPageOf(agents, { agents, conversations })).toBe("agents");
		expect(popupPageOf(conversations, { agents, conversations })).toBe(
			"conversations",
		);
	});

	it("throws for a page that draws no popups, rather than lifting anything", () => {
		const sidebar = { id: 3 };
		expect(() => popupPageOf(sidebar, { agents, conversations })).toThrow(
			/a page that draws none \(web contents 3\)/,
		);
		// A view with no page yet is no page at all.
		expect(() =>
			popupPageOf(agents, { agents: undefined, conversations }),
		).toThrow(/web contents 1/);
	});

	it("names every page that draws popups", () => {
		expect(POPUP_PAGES).toEqual(["agents", "conversations"]);
	});
});
