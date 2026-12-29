import { afterEach, describe, expect, it } from "vitest";
import {
  INJECTED_TEXTS,
  injected,
  injectedTextProblem,
  injectedTextsDoc,
  applyInjectedTexts,
  type InjectedTextName,
} from "./injectedTexts.js";
import { DEVHUB_SKILLS } from "../main/agent/devhubSkill.js";
import { configSkillText } from "../main/agent/configSkill.js";

afterEach(() => applyInjectedTexts({}));

describe("DevHub's injected texts", () => {
  it("fills each default's placeholders, and takes the person's text by name", () => {
    expect(injected("sent_back", { ID: "3", TITLE: "t", WHY: "w" })).toMatch(
      /^!3「t」はまだマスターに上げていません: w\n/u,
    );
    // Changed words are a new escalation: never `escalation edit`, which a
    // withdrawn one refuses, nor a reraise, which rewords nothing.
    expect(injected("sent_back", { ID: "3", TITLE: "t", WHY: "w" })).toMatch(
      /escalation new で新しいエスカレーションとして[^]*--title/u,
    );
    applyInjectedTexts({ leader_prefix: "リーダー: " });
    expect(injected("leader_prefix")).toBe("リーダー: ");
  });

  it("gives the person's prefix and notice form to every text that goes inside one", () => {
    applyInjectedTexts({
      system_prefix: "DevHub: ",
      leader_notice: "<{KIND}> {WHAT}",
      member_cut: "%{TASK}: 途中で切れた",
    });
    for (const [name, one] of Object.entries(INJECTED_TEXTS)) {
      if (!("inside" in one)) continue;
      expect(injected(name as InjectedTextName)).toMatch(
        one.inside.name === "system_prefix"
          ? /^DevHub: [^]/u
          : new RegExp(`^<${one.inside.kind}> [^]`, "u"),
      );
    }
    expect(injected("member_cut", { TASK: "3" })).toBe(
      "<member_cut> %3: 途中で切れた",
    );
    // The skill teaches the words a member will read.
    applyInjectedTexts({ system_prefix: "DevHub: ", leader_prefix: "長: " });
    const skill = DEVHUB_SKILLS["devhub-member"]!.text("devhub");
    expect(skill).toContain("`DevHub: `");
    expect(skill).toContain("`長: `");
    expect(skill).not.toMatch(/システム: |リーダーより: /u);
  });

  it("types none of the prefixes, nor the notice form, inside another text", () => {
    // `trouble_screening` names its line by the event line's own form, no event of a task.
    const own = ["leader_notice", "trouble_screening"];
    const prefixes = [
      "system_prefix",
      "master_prefix",
      "leader_prefix",
    ] as const;
    for (const [name, one] of Object.entries(INJECTED_TEXTS)) {
      for (const prefix of prefixes)
        if (name !== prefix)
          expect({
            name,
            typed: one.text.includes(INJECTED_TEXTS[prefix].text),
          }).toEqual({ name, typed: false });
      if (!own.includes(name)) expect(one.text).not.toMatch(/^\[/u);
    }
  });

  it("says a held card by its state's rules, never of a gate", () => {
    const locked = injected("card_held_locked", { TASK: "7", STEP: "release" });
    expect(locked).toContain("自分では戻さないでください");
    expect(locked).toContain('--task 7 --step "release"');
    for (const rule of [locked, injected("card_held_free", { TASK: "7" })])
      expect(rule).not.toContain("ゲート");
  });

  it("asks the master of leftovers that are neither kept nor temporary", () => {
    expect(INJECTED_TEXTS.cleanup_leftovers.text).toMatch(
      /一時ファイルだけなら .*--discard、どちらとも言えなければ、捨ててよいかを escalation new/u,
    );
  });

  it("say which placeholders the default leaves out, read from the default", () => {
    const line = (name: InjectedTextName) =>
      injectedTextsDoc()
        .split("\n")
        .find((one) => one.startsWith(`- \`${name}\``));
    expect(line("card_held")).toContain(
      "。既定に出ないもの: {TASK}、{AT}。既定:",
    );
    expect(line("sent_back")).not.toContain("既定に出ないもの");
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
