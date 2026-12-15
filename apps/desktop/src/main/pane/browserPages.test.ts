import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/layoutTree.js";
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
				return Promise.resolve(9);
			},
			tabUrl: (_workspaceId, tab) =>
				tab === "3" ? "https://example.test/a" : undefined,
		});
		expect(port.of).toBe("browser");
		expect(OWNED.browser).toBe(false);
		const pages = await port.pages("w1");
		expect(pages.map((one) => one.id)).toEqual(["3", "7"]);
		expect(await port.pages("w2")).toEqual([]);
		expect(port.refusal("w1", pages[0]!, [])).toBeUndefined();
		expect(
			await port.make!("w1", { pane: "r1", size: { cols: 80, rows: 24 } }),
		).toBe("9");
		expect(made).toEqual(["w1"]);
	});
});
