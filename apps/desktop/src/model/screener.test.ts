import { describe, expect, it } from "vitest";
import { screenerPrompt, screenerReplyOf } from "./screener.js";

describe("the screener's reply (statiolake/project-items#304)", () => {
  it("reads the verdict, the reason and the summary under its label", () => {
    expect(
      screenerReplyOf(
        "**master**\n本番への作用で取り消せない\n要約:\n本番 DB を今夜移すか\n選択肢: 今夜 / 来週",
      ),
    ).toEqual({
      kind: "verdict",
      verdict: "master",
      reason: "本番への作用で取り消せない",
      summary: "本番 DB を今夜移すか\n選択肢: 今夜 / 来週",
    });
    // The summary on the label's own line, the label emphasised.
    expect(screenerReplyOf("leader\n理由\n**要約:** 実装の選び方")).toEqual({
      kind: "verdict",
      verdict: "leader",
      reason: "理由",
      summary: "実装の選び方",
    });
  });

  it("does not read a reply without a reason or a summary: never guessed", () => {
    expect(screenerReplyOf("master\n理由だけ")).toEqual({
      kind: "unreadable",
      why: "スクリーナーがエスカレーションの要約を書かなかった",
    });
    expect(screenerReplyOf("master\n理由\n要約:")).toMatchObject({
      kind: "unreadable",
    });
    expect(screenerReplyOf("master\n要約:\n要約だけ")).toEqual({
      kind: "unreadable",
      why: "スクリーナーが master の理由を書かなかった",
    });
    expect(screenerReplyOf("たぶん master\n理由\n要約:\nx")).toMatchObject({
      kind: "unreadable",
    });
  });

  it("asks for the summary in the same reply as the verdict", () => {
    const prompt = screenerPrompt(
      {
        kind: "question",
        title: "本番 DB を移行するか",
        question: {
          markdown: "今夜か来週か",
          options: ["今夜", "来週"],
          at: 0,
        },
        links: [],
      } as unknown as Parameters<typeof screenerPrompt>[0],
      0,
    );
    expect(prompt).toContain("「要約:」");
    expect(prompt).toContain("題: 本番 DB を移行するか");
    expect(prompt).toContain("ボタン: 今夜 / 来週");
  });
});
