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
      /^!3「t」はまだマスターに上げていません: w\n/u,
    );
    // Changed words are a new escalation: never `escalation edit`, which a
    // withdrawn one refuses (#346), nor a reraise, which rewords nothing.
    expect(injected("sent_back", { ID: "3", TITLE: "t", WHY: "w" })).toMatch(
      /escalation new で新しいエスカレーションとして[^]*--title/u,
    );
    applyInjectedTexts({ leader_prefix: "リーダー: " });
    expect(injected("leader_prefix")).toBe("リーダー: ");
  });

  it("says a held card by its state's rules, never of a gate (statiolake/project-items#333)", () => {
    const locked = injected("card_held_locked", { TASK: "7", STEP: "release" });
    expect(locked).toContain("自分では戻さないでください");
    expect(locked).toContain('--task 7 --step "release"');
    for (const rule of [locked, injected("card_held_free", { TASK: "7" })])
      expect(rule).not.toContain("ゲート");
  });

  it("uses in each default only the placeholders it declares", () => {
    for (const [name, one] of Object.entries(INJECTED_TEXTS))
      expect({ name, problem: injectedTextProblem(name, one.text) }).toEqual({
        name,
        problem: undefined,
      });
  });

  it("refuses an unknown name or a placeholder the text does not take", () => {
    expect(injectedTextProblem("nope", "x")).toMatch(
      /という差し込み文面はありません/u,
    );
    expect(injectedTextProblem("sent_back", "{ID} {TASK}")).toMatch(
      /\{TASK\} は sent_back のプレースホルダーではありません \(使えるのは \{ID\}, \{TITLE\}, \{WHY\}\)/u,
    );
    expect(injectedTextProblem("leader_prefix", "{X}")).toMatch(
      /プレースホルダーはありません/u,
    );
  });

  it("are listed, with their defaults, in the /devhub-config skill", () => {
    const skill = configSkillText("devhub");
    expect(skill).toContain(injectedTextsDoc());
    for (const name of Object.keys(INJECTED_TEXTS))
      expect(skill).toContain(`\`${name}\``);
  });
});
