import { aWorkspaceId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { OWNED } from "../../model/pageKinds.js";
import { extensionPages } from "./extensionPages.js";

describe("an extension's page as a page", () => {
	it("is one per enabled extension with a page, not owned by its pane, and never refuses a close", async () => {
		const port = extensionPages({
			pages: () => [{ repository: "me/pager", title: "Pager" }],
		});
		expect(port.of).toBe("page");
		expect(OWNED.page).toBe(false);
		expect(port.make).toBeUndefined();
		expect(await port.pages(aWorkspaceId("w1"))).toEqual([
			{ id: "me/pager", label: "Pager" },
		]);
		expect(
			port.refusal(aWorkspaceId("w1"), { id: "me/pager", label: "Pager" }, []),
		).toBeUndefined();
	});
});
