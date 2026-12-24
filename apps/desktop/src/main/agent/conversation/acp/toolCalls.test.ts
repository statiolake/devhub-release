/** A tool call as an ACP agent tells of it (`toolCalls.ts`). */

import { describe, expect, it } from "vitest";
import { acpToolOutput, wholeFileDiff } from "./toolCalls.js";

describe("wholeFileDiff", () => {
	it("says a new file as all added", () => {
		expect(wholeFileDiff("/a", undefined, "x\n")).toBe(
			"--- /dev/null\n+++ /a\n@@ -0,0 +1,1 @@\n+x\n",
		);
	});

	it("says a line changed as that line with what is around it, whatever ends the lines", () => {
		const file = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
		for (const end of ["\n", "\r\n"]) {
			const text = (lines: readonly string[]) =>
				lines.map((line) => `${line}${end}`).join("");
			expect(wholeFileDiff("/a", text(file), text(file.with(5, "six")))).toBe(
				"--- /a\n+++ /a\n@@ -3,7 +3,7 @@\n 3\n 4\n 5\n-6\n+six\n 7\n 8\n 9\n",
			);
		}
	});

	it("says a file emptied as all removed", () => {
		expect(wholeFileDiff("/a", "x\ny\n", "")).toBe(
			"--- /a\n+++ /a\n@@ -1,2 +0,0 @@\n-x\n-y\n",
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
