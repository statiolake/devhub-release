import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	checkAttachments,
	MAX_FILE,
	placeEscalationAttachments,
} from "./attachments.js";
import { splitAttachments } from "../../model/escalationAttachments.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const SVG = new TextEncoder().encode(
	'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
);

function folder(): string {
	return mkdtempSync(join(tmpdir(), "devhub-att-"));
}

describe("attachments", () => {
	it("takes pictures by their bytes, and refuses the rest with the reason", () => {
		expect(() =>
			checkAttachments([
				{ name: "a.png", bytes: PNG },
				{ name: "b.svg", bytes: SVG },
			]),
		).not.toThrow();
		expect(() => checkAttachments([{ name: "a.txt", bytes: PNG }])).toThrow(
			/not a picture/u,
		);
		expect(() => checkAttachments([{ name: "a.jpg", bytes: PNG }])).toThrow(
			/bytes are not one/u,
		);
		const big = new Uint8Array(MAX_FILE + 1);
		big.set(PNG);
		expect(() => checkAttachments([{ name: "big.png", bytes: big }])).toThrow(
			/at most 10.0 MB/u,
		);
	});

	it("copies them into the escalation's folder and says them under ## 添付", () => {
		const into = join(folder(), "12");
		const out = placeEscalationAttachments("body\n\n", into, [
			{ name: "shot.png", bytes: PNG, caption: "修正後の [画面]" },
			{ name: "shot.png", bytes: PNG },
		]);
		expect(readdirSync(into).sort()).toEqual(["a1-shot.png", "a2-shot.png"]);
		expect(readFileSync(join(into, "a1-shot.png"))).toEqual(Buffer.from(PNG));
		expect(out).toBe(
			`body\n\n## 添付\n\n**修正後の [画面]** — *shot.png*\n\n![修正後の 画面](<${join(into, "a1-shot.png")}>)\n\n*shot.png*\n\n![shot.png](<${join(into, "a2-shot.png")}>)`,
		);
		expect(placeEscalationAttachments("body", into, [])).toBe("body");
	});

	it("writes the section the task view reads back as thumbnails", () => {
		const into = folder();
		const out = placeEscalationAttachments("## 決めてほしいこと\n\nx", into, [
			{ name: "shot.png", bytes: PNG, caption: "修正後の [画面]" },
			{ name: "flow.svg", bytes: SVG },
		]);
		expect(splitAttachments(out)).toEqual({
			body: "## 決めてほしいこと\n\nx",
			attachments: [
				{
					path: join(into, "a1-shot.png"),
					name: "shot.png",
					caption: "修正後の [画面]",
				},
				{ path: join(into, "a2-flow.svg"), name: "flow.svg" },
			],
		});
	});

	it("draws a picture the body names by its file name where it is named", () => {
		const into = folder();
		const out = placeEscalationAttachments(
			"before\n\n![修正後](shot.png)\n\nafter `![x](flow.svg)`\n\n![](https://example.com/shot.png)",
			into,
			[
				{ name: "shot.png", bytes: PNG },
				{ name: "flow.svg", bytes: SVG },
			],
		);
		expect(out).toBe(
			`before\n\n![修正後](<${join(into, "a1-shot.png")}>)\n\nafter \`![x](flow.svg)\`\n\n![](https://example.com/shot.png)\n\n## 添付\n\n*flow.svg*\n\n![flow.svg](<${join(into, "a2-flow.svg")}>)`,
		);
		const all = placeEscalationAttachments("![a](shot.png)", folder(), [
			{ name: "shot.png", bytes: PNG },
		]);
		expect(all).not.toContain("## 添付");
	});

	it("refuses a name in the body that two attachments share", () => {
		expect(() =>
			placeEscalationAttachments("![a](shot.png)", folder(), [
				{ name: "shot.png", bytes: PNG },
				{ name: "shot.png", bytes: PNG },
			]),
		).toThrow(/names 2 attachments/u);
	});
});
