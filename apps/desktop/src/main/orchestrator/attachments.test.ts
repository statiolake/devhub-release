import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	checkAttachments,
	MAX_FILE,
	placeEscalationAttachments,
} from "./attachments.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7]);
const SVG = new TextEncoder().encode(
	'<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>',
);

const AVIF = new Uint8Array(
	Buffer.from("\0\0\0\x18ftypavif\0\0\0\0avifmif1", "latin1"),
);

function folder(): string {
	return makeTempDir("devhub-att-");
}

describe("attachments", () => {
	it("takes pictures by their bytes, and refuses the rest with the reason", () => {
		expect(() =>
			checkAttachments([
				{ name: "a.png", bytes: PNG },
				{ name: "b.svg", bytes: SVG },
				{ name: "c.avif", bytes: AVIF },
				{ name: "d.jpg", bytes: PNG },
			]),
		).not.toThrow();
		expect(() =>
			checkAttachments([
				{ name: "a.png", bytes: new TextEncoder().encode("a log") },
			]),
		).toThrow(/^a\.png は画像として扱えません/u);
		const big = new Uint8Array(MAX_FILE + 1);
		big.set(PNG);
		expect(() => checkAttachments([{ name: "big.png", bytes: big }])).toThrow(
			/添付は 1 つ 10 MB までです/u,
		);
	});

	it("copies them into the escalation's folder and draws each where the body names it", () => {
		const into = join(folder(), "12");
		const out = placeEscalationAttachments(
			"before\n\n![修正後](shot.png)\n\n![](flow.svg)\n\n![](https://example.com/x.png)",
			into,
			[
				{ name: "shot.png", bytes: PNG },
				{ name: "flow.svg", bytes: SVG, caption: "流れ [図]" },
			],
		);
		expect(readdirSync(into).sort()).toEqual(["a1-shot.png", "a2-flow.svg"]);
		expect(readFileSync(join(into, "a1-shot.png"))).toEqual(Buffer.from(PNG));
		// An empty alt takes the caption.
		expect(out).toBe(
			`before\n\n![修正後](<${join(into, "a1-shot.png")}>)\n\n![流れ 図](<${join(into, "a2-flow.svg")}>)\n\n![](https://example.com/x.png)`,
		);
		expect(out).not.toContain("## 添付");
		expect(placeEscalationAttachments("body", into, [])).toBe("body");
	});

	it("names a copy by what it holds, whatever its file was called", () => {
		const into = join(folder(), "14");
		const out = placeEscalationAttachments("![a](shot.jpg)", into, [
			{ name: "shot.jpg", bytes: PNG },
		]);
		expect(out).toBe(`![a](<${join(into, "a1-shot.jpg.png")}>)`);
	});

	it("refuses an attachment the body does not place, naming it and the embed, before writing anything", () => {
		const into = join(folder(), "13");
		expect(() =>
			placeEscalationAttachments("![a](shot.png)\n\n`![b](flow.svg)`", into, [
				{ name: "shot.png", bytes: PNG },
				{ name: "flow.svg", bytes: SVG },
			]),
		).toThrow(
			/添付 flow\.svg が本文のどこにも置かれていません[\s\S]*!\[説明\]\(flow\.svg\)/u,
		);
		expect(() => readdirSync(into)).toThrow();
	});

	it("refuses a name in the body that two attachments share", () => {
		expect(() =>
			placeEscalationAttachments("![a](shot.png)", folder(), [
				{ name: "shot.png", bytes: PNG },
				{ name: "shot.png", bytes: PNG },
			]),
		).toThrow(/shot\.png は複数の添付の名前です/u);
	});
});
