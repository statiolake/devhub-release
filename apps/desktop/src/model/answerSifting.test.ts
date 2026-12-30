import { anEscalationId, anEscalationNumber } from "./ids.testKit.js";
import { describe, expect, it } from "vitest";
import { answerReader, siftPrompt } from "./answerSifting.js";

describe("who reads the master's worded answer", () => {
  it("is asked with the question, its choices and the answer", () => {
    const prompt = siftPrompt(
      {
        title: "DB を移すか",
        question: {
          markdown: "今夜か来週か",
          at: 1,
          options: ["今夜", "来週"],
        },
      },
      {
        escalationId: anEscalationId(3),
        number: anEscalationNumber(3),
        at: 2,
        title: "DB を移すか",
        answers: [{ text: "静かな時間に", option: "今夜" }],
      },
    );
    expect(prompt).toContain("題: DB を移すか\n今夜か来週か");
    expect(prompt).toContain("選択肢: 今夜 / 来週");
    expect(prompt).toContain("選択肢「今夜」 補足「静かな時間に」");
  });

  it.each([
    ["leader", "leader"],
    ["**Member**", "member"],
    ["", undefined],
    ["leader か member", undefined],
  ])("reads %j as %s", (reply, reader) => {
    expect(answerReader(reply)).toBe(reader);
  });
});
