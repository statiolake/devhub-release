import { describe, expect, it } from "vitest";
import {
	NO_VISUAL_FLAG,
	NO_VISUAL_SHOWN,
	imageTargets,
} from "../../model/escalationVisuals.js";
import {
	FIGURE_EXAMPLE,
	FIGURE_FORMS,
	FIGURE_PURPOSE,
} from "../../model/figureGuide.js";
import { noVisualRefusal, unreferencedRefusal } from "./escalationRefusals.js";

describe("an Agent's escalation body refused", () => {
	it("teaches by itself: what counts, what a figure is for, its form, and that none is a choice", () => {
		const refusal = noVisualRefusal("escalation new");
		// What counts, and that Mermaid does not: a body with only that is refused.
		expect(refusal).toContain("本文に置いた画像ファイル、```svg、```vega-lite");
		expect(refusal).toContain("```mermaid は描かれるが数えない");
		expect(refusal).toContain(FIGURE_PURPOSE);
		for (const { about, form } of FIGURE_FORMS)
			expect(refusal).toContain(`- ${about} → ${form}`);
		expect(refusal).toContain(FIGURE_EXAMPLE);
		expect(refusal).toContain("escalation new をやり直してください");
		expect(refusal).toContain("/devhub-browser");
		expect(refusal).toContain("devhub --tell browser take-screenshot");
		expect(refusal).toContain("--attach shot.png=説明");
		expect(refusal).toContain("![説明](shot.png)");
		expect(refusal).toContain(`${NO_VISUAL_FLAG} を付ける: それも正しい選択`);
		expect(refusal).toContain(NO_VISUAL_SHOWN);
	});

	it("names each attachment the body does not place", () => {
		const unplaced = unreferencedRefusal(["flow.svg"]);
		expect(unplaced).toContain(
			"添付 flow.svg が本文のどこにも置かれていません",
		);
		expect(unplaced).toContain("![説明](flow.svg)");
	});

	it("spells the reference so that writing it places the attachment", () => {
		const unplaced = unreferencedRefusal(["my shot (1).png"]);
		expect(imageTargets(unplaced)).toEqual(["my shot (1).png"]);
	});
});
