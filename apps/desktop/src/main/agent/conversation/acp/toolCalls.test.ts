/** A tool call as an ACP agent tells of it (`toolCalls.ts`). */

import { describe, expect, it } from "vitest";
import { acpToolOutput, wholeFileDiff } from "./toolCalls.js";

describe("wholeFileDiff", () => {
	it("says a new file as all added", () => {
		expect(wholeFileDiff("/a", undefined, "x\n")).toBe(
			"--- /dev/null\n+++ /a\n@@ -0,0 +1,1 @@\n+x\n",
		);
	});
});

describe("toolOutput", () => {
	it("is each block the call gave back, a picture as a picture", () => {
		const block = (content: Record<string, string>) => ({
			type: "content",
			content,
		});
		expect(
			acpToolOutput(
				[
					block({ type: "text", text: "Drawn." }),
					block({ type: "image", mimeType: "image/png", data: "AAAA" }),
				],
				undefined,
			),
		).toEqual([
			{ kind: "text", text: "Drawn." },
			{
				kind: "image",
				image: {
					mediaType: "image/png",
					source: { kind: "data", base64: "AAAA" },
					label: "image",
				},
			},
		]);
	});
});
