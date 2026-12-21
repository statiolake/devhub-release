import { describe, expect, it } from "vitest";
import { NO_VISUAL_FLAG } from "../../model/escalationVisuals.js";
import { noVisualRefusal, unreferencedRefusal } from "./escalationRefusals.js";

describe("an Agent's escalation body refused", () => {
	it("refuses in words that say what to do next", () => {
		const refusal = noVisualRefusal("escalation new");
		expect(refusal).toContain("スクリーンショットも図もありません");
		expect(refusal).toContain("/devhub-browser");
		expect(refusal).toContain("devhub --tell browser take-screenshot");
		expect(refusal).toContain("--attach shot.png=説明");
		expect(refusal).toContain("![説明](shot.png)");
		expect(refusal).toContain("```mermaid、```svg、```vega-lite");
		expect(refusal).toContain("言葉でも説明");
		expect(refusal).toContain(`${NO_VISUAL_FLAG} を付けて escalation new`);
		expect(refusal).toContain("まだ作っていないだけなら付けません");
		const unplaced = unreferencedRefusal(["flow.svg"]);
		expect(unplaced).toContain(
			"添付 flow.svg が本文のどこにも置かれていません",
		);
		expect(unplaced).toContain("![説明](flow.svg)");
	});
});
