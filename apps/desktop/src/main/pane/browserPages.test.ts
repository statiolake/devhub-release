import {
	aWorkspaceId,
	aPageId,
	aBrowserTabId,
} from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/pageKinds.js";
import { browserPages } from "./browserPages.js";

describe("a browser tab as a page", () => {
	it("is each tab of the Workspace's browser, not owned by its pane, made as a blank tab", async () => {
		const made: string[] = [];
		const port = browserPages({
			tabPages: (workspaceId) =>
				workspaceId === "w1"
					? [
							{ id: "3", label: "Example" },
							{ id: "7", label: "新しいタブ" },
						]
					: [],
			newTab: (workspaceId, url) => {
				made.push(url === undefined ? workspaceId : `${workspaceId} ${url}`);
				return Promise.resolve(aBrowserTabId(9));
			},
			tabUrl: (_workspaceId, tab) =>
				tab === aBrowserTabId(3) ? "https://example.test/a" : undefined,
			closedPage: () => undefined,
		});
		expect(port.of).toBe("browser");
		expect(OWNED.browser).toBe(false);
		const pages = await port.pages(aWorkspaceId("w1"));
		expect(pages.map((one) => one.id)).toEqual([3, 7]);
		expect(await port.pages(aWorkspaceId("w2"))).toEqual([]);
		expect(port.refusal(aWorkspaceId("w1"), pages[0]!, [])).toBeUndefined();
		expect(
			await port.make!(aWorkspaceId("w1"), {
				pane: aPageId("r1"),
				size: { cols: 80, rows: 24 },
				place: { kind: "tab", focus: true },
			}),
		).toBe(9);
		expect(made).toEqual(["w1"]);
	});
});
