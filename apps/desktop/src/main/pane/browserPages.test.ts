import { aPageId, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { PAGE_KIND } from "../../model/page.js";
import { browserPages } from "./browserPages.js";
import type { PageEntry } from "./ports.js";

const tab = (id: string, label: string): PageEntry<"browser"> => ({
	page: { id: aPageId(id), content: { kind: "browser" } },
	label,
});

describe("a browser tab as a page", () => {
	it("is each tab of the Workspace's browser, not living in its pane, made as a blank tab", async () => {
		const made: string[] = [];
		const port = browserPages({
			tabPages: (workspaceId) =>
				workspaceId === "w1"
					? [tab("tab3", "Example"), tab("tab7", "新しいタブ")]
					: [],
			newTab: (workspaceId, pageId, url) => {
				made.push(
					[workspaceId, pageId, ...(url === undefined ? [] : [url])].join(" "),
				);
				return Promise.resolve();
			},
			tabUrl: (_workspaceId, pageId) =>
				pageId === aPageId("tab3") ? "https://example.test/a" : undefined,
			closedPage: () => undefined,
		});
		expect(port.kind).toBe("browser");
		expect(PAGE_KIND.browser.livesIn).toBe("workspace");
		const pages = await port.pages(aWorkspaceId("w1"), []);
		expect(pages.map((one) => one.page.id)).toEqual(["tab3", "tab7"]);
		expect(await port.pages(aWorkspaceId("w2"), [])).toEqual([]);
		expect(port.refusal).toBeUndefined();
		if (port.making?.kind !== "made-first") throw new Error("not made first");
		const page = await port.making.make(aWorkspaceId("w1"), {
			start: { kind: "browser" },
			size: { cols: 80, rows: 24 },
		});
		expect(page.content).toEqual({ kind: "browser" });
		// The browser keeps the tab by its page's id.
		expect(made).toEqual([`w1 ${page.id}`]);
	});
});
