import { aPageId, anExtension, aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { PAGE_KIND, type PageOf } from "../../model/page.js";
import { extensionPages } from "./extensionPages.js";

describe("an extension's page as a page", () => {
	it("is one per enabled extension with a page, not living in its pane, and never refuses a close", async () => {
		const extension = anExtension("me/pager");
		const port = extensionPages({
			pages: () => [{ repository: extension, title: "Pager" }],
		});
		expect(port.kind).toBe("extension");
		expect(PAGE_KIND.extension.livesIn).toBe("workspace");
		expect(port.making).toBeUndefined();
		expect(await port.pages(aWorkspaceId("w1"), [])).toEqual([
			{
				page: {
					id: expect.any(String) as unknown,
					content: { kind: "extension", extension },
				},
				label: "Pager",
			},
		]);
		// Known already, it is that one, and never another extension's.
		const known = (id: string, of: string): PageOf<"extension"> => ({
			id: aPageId(id),
			content: { kind: "extension", extension: anExtension(of) },
		});
		const pager = known("p2", "me/pager");
		expect(
			await port.pages(aWorkspaceId("w1"), [known("p1", "me/other"), pager]),
		).toEqual([{ page: pager, label: "Pager" }]);
		expect(port.refusal).toBeUndefined();
	});
});
