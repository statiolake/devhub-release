import type { PageId } from "../../model/ids.js";
import { aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it, vi } from "vitest";
import {
	operatedBrowserKey,
	operatedBrowserNotices,
} from "./operatedNotices.js";

function notices(shown: (tabId: PageId) => boolean) {
	const open = vi.fn();
	const takeOver = vi.fn();
	const said = operatedBrowserNotices({
		browsers: [
			{
				workspaceId: aWorkspaceId("w1"),
				label: "alpha",
				operated: [aPageId("tab3"), aPageId("tab5")],
			},
			{ workspaceId: aWorkspaceId("w2"), label: "beta", operated: [] },
		],
		shown,
		open,
		takeOver,
	});
	return { said, open, takeOver };
}

describe("the notice of a browser an Agent operates", () => {
	it("holds for the whole operation, one per browser, drawn while no operated page is on screen", () => {
		const { said } = notices((tabId) => tabId === aPageId("tab3"));
		expect(said).toHaveLength(1);
		expect(said[0]).toMatchObject({
			key: operatedBrowserKey(aWorkspaceId("w1")),
			summary: "alpha のブラウザをエージェントが操作しています。",
		});
		expect(said[0]?.inView).toBeUndefined();
		expect(said[0]?.actions?.map((one) => one.label)).toEqual([
			"開く",
			"引き継ぐ",
		]);
	});

	it("is in view, and still held, while every operated page is on screen", () => {
		const { said } = notices(() => true);
		expect(said).toHaveLength(1);
		expect(said[0]?.inView).toBe(true);
	});

	it("opens the page out of sight, and its 引き継ぐ opens it and takes the browser over", () => {
		const { said, open, takeOver } = notices(
			(tabId) => tabId === aPageId("tab3"),
		);
		said[0]?.actions?.[0]?.run();
		expect(open).toHaveBeenCalledWith("w1", aPageId("tab5"));
		expect(takeOver).not.toHaveBeenCalled();
		said[0]?.actions?.[1]?.run();
		expect(open).toHaveBeenLastCalledWith("w1", aPageId("tab5"));
		expect(takeOver).toHaveBeenCalledWith("w1");
	});
});
