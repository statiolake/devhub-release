import { afterEach, describe, expect, it } from "vitest";
import {
  INJECTED_TEXTS,
  injected,
  injectedTextProblem,
  injectedTextsDoc,
  applyInjectedTexts,
} from "./injectedTexts.js";
import { configSkillText } from "../main/agent/configSkill.js";

afterEach(() => applyInjectedTexts({}));

describe("DevHub's injected texts", () => {
  it("fills each default's placeholders, and takes the person's text by name", () => {
    expect(injected("sent_back", { ID: "3", TITLE: "t", WHY: "w" })).toMatch(
      /^!3「t」は差し戻します.*足りないもの: w/u,
    );
    applyInjectedTexts({ leader_prefix: "リーダー: " });
    expect(injected("leader_prefix")).toBe("リーダー: ");
  });

  it("uses in each default only the placeholders it declares", () => {
    for (const [name, one] of Object.entries(INJECTED_TEXTS))
      expect({ name, problem: injectedTextProblem(name, one.text) }).toEqual({
        name,
        problem: undefined,
      });
  });

  it("refuses an unknown name or a placeholder the text does not take", () => {
    expect(injectedTextProblem("nope", "x")).toMatch(/no injected text/u);
    expect(injectedTextProblem("sent_back", "{ID} {TASK}")).toMatch(
      /\{TASK\} is not a placeholder of sent_back \(it takes \{ID\}, \{TITLE\}, \{WHY\}\)/u,
    );
    expect(injectedTextProblem("leader_prefix", "{X}")).toMatch(
      /it takes none/u,
    );
  });

  it("are listed, with their defaults, in the /devhub-config skill", () => {
    const skill = configSkillText("devhub");
    expect(skill).toContain(injectedTextsDoc());
    for (const name of Object.keys(INJECTED_TEXTS))
      expect(skill).toContain(`\`${name}\``);
  });
});
