import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/layoutTree.js";
import { extensionPages } from "./extensionPages.js";

describe("an extension's page as a page", () => {
	it("is one per enabled extension with a page, not owned by its pane, and never refuses a close", async () => {
		const port = extensionPages({
			pages: () => [{ id: "me/pager", label: "Pager" }],
		});
		expect(port.of).toBe("page");
		expect(OWNED.page).toBe(false);
		expect(port.make).toBeUndefined();
		expect(await port.pages("w1")).toEqual([
			{ id: "me/pager", label: "Pager" },
		]);
		expect(
			port.refusal("w1", { id: "me/pager", label: "Pager" }, []),
		).toBeUndefined();
	});
});
