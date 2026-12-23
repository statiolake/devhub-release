import { describe, expect, it } from "vitest";
import { memberSkillText } from "../main/agent/devhubSkill.js";
import { charterFor } from "../main/orchestrator/orchestratorCharter.js";
import { NO_VISUAL_FLAG, NO_VISUAL_SHOWN } from "./escalationVisuals.js";
import {
  FIGURE_PURPOSE,
  NO_FIGURE_CHOICE,
  TIME_AXIS,
  VISUAL_RULE,
  VISUALS_COUNTED,
} from "./figureGuide.js";
import { VERB_CARDS } from "./verbCards.js";

const CLI = "/opt/devhub/devhub";

describe("what a figure is for", () => {
  it("is ruled in the same words wherever an Agent is told how to raise", () => {
    for (const text of [
      memberSkillText(CLI),
      charterFor("fork", CLI),
      VERB_CARDS["escalation-new"].help[0].text,
      VERB_CARDS["task-done"].help[0].text,
    ])
      expect(text).toContain(VISUAL_RULE);
    expect(memberSkillText(CLI)).toContain(FIGURE_PURPOSE);
    expect(memberSkillText(CLI)).toContain(TIME_AXIS);
  });

  it("counts svg and vega-lite, and says that Mermaid is drawn and does not", () => {
    for (const text of [VISUAL_RULE, VISUALS_COUNTED]) {
      expect(text).toContain("本文に置いた画像ファイル、```svg、```vega-lite");
      expect(text).toContain("```mermaid は描かれるが数えない");
    }
  });

  it("makes no figure a choice, said as the master is shown it", () => {
    expect(VISUAL_RULE).toContain(
      `${NO_VISUAL_FLAG} を付ける (それも正しい選択`,
    );
    expect(NO_FIGURE_CHOICE).toContain(NO_VISUAL_FLAG);
    expect(NO_FIGURE_CHOICE).toContain(NO_VISUAL_SHOWN);
  });
});
