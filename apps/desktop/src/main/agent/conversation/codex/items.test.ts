/** What an image Codex names by a URL is: its own bytes, or a place. */

import { describe, expect, it } from "vitest";
import { imageAtUrl, imageOfBytes } from "../../../../model/conversation.js";
import { imageAt } from "./items.js";

describe("an image named by a URL", () => {
	it("is its own bytes in a data: URL, with parameters or none", () => {
		for (const url of [
			"data:image/png;base64,AAAA",
			"data:image/png;name=a.png;base64,AAAA",
		])
			expect(imageAt(url)).toEqual(imageOfBytes("image/png", "AAAA"));
	});

	it("is a place in any other, a data: URL that is no base64 among them", () => {
		for (const url of [
			"https://example.com/a.png",
			"data:image/svg+xml,%3Csvg/%3E",
			"data:;base64,AAAA",
		])
			expect(imageAt(url)).toEqual(imageAtUrl(url));
	});
});
