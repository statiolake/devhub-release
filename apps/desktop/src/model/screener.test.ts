import { taskId } from "./orchestrationIds.js";
import { describe, expect, it } from "vitest";
import {
  SCREENER_CRITERIA,
  SCREENER_ORDER,
  SEND_BACK_ASKS,
  SUBJECT_IDENTIFIED,
} from "./ruleCards.js";
import { screenerPrompt, screenerReplyOf } from "./screener.js";
import { cardFactsLine, stepFactsLine } from "./escalationBrief.js";
import { bothRead } from "./refusal.js";

/** The facts of a task with no steps, Issue or pull request, as every prompt is given some. */
const NO_STEPS = stepFactsLine(taskId(1), { kind: "none" });
const NO_CARDS = cardFactsLine(taskId(1), { issue: undefined, pulls: [] });
const FACTS = [NO_STEPS, NO_CARDS];

describe("the screener's reply", () => {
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
      reason: bothRead("スクリーナーがエスカレーションの要約を書かなかった"),
    });
    expect(screenerReplyOf("master\n理由\n要約:")).toMatchObject({
      kind: "unreadable",
    });
    expect(screenerReplyOf("master\n要約:\n要約だけ")).toEqual({
      kind: "unreadable",
      reason: {
        message: "スクリーナーが master の理由を書かなかった",
        shown: "スクリーナーが判定の理由を書きませんでした",
      },
    });
    expect(screenerReplyOf("たぶん master\n理由\n要約:\nx")).toMatchObject({
      kind: "unreadable",
    });
  });

  it("puts DevHub's pre-checks to it under its heading, one line each; none, no heading", () => {
    const one = {
      kind: "question",
      title: "PR 123 をマージしてよいか",
      question: { markdown: "CI が通った", at: 0 },
      links: [],
    } as unknown as Parameters<typeof screenerPrompt>[0];
    const prompt = screenerPrompt(one, 0, FACTS, [
      "題に「PR 123」とかいてありますが、これは自分自身の PR 123 をさしていませんか？",
    ]);
    expect(prompt).toContain(
      "事前確認で以下の点がきになりました。他と合わせてこちらも確認してください。\n- 題に「PR 123」とかいてありますが、これは自分自身の PR 123 をさしていませんか？",
    );
    expect(screenerPrompt(one, 0, FACTS)).not.toContain("事前確認で以下の点");
  });

  it("says the task's step facts in every case, and criterion 4 only where they say a step is pending", () => {
    const one = {
      kind: "question",
      title: "レビューを公開してよいか",
      question: { markdown: "公開してよいか", at: 0 },
      links: [],
    } as unknown as Parameters<typeof screenerPrompt>[0];
    const prompt = screenerPrompt(one, 0, FACTS);
    expect(prompt).toContain(NO_STEPS);
    expect(prompt).toContain(
      "ほかのときに --step を付けて上げ直すよう求めてはいけない",
    );
    expect(prompt).not.toContain("あるときだけ下の事前確認に出る");
  });

  it("sends back an unidentifiable subject before anything goes up", () => {
    const one = {
      kind: "question",
      title: "#123 を本番に出してよいか",
      question: { markdown: "出してよいですか", at: 0 },
      links: [],
    } as unknown as Parameters<typeof screenerPrompt>[0];
    const prompt = screenerPrompt(one, 0, FACTS);
    expect(prompt).toContain(`${SCREENER_ORDER.ja}。`);
    // The order is said after the criteria and before the verdicts.
    expect(prompt.indexOf(SCREENER_ORDER.ja)).toBeLessThan(
      prompt.indexOf("判定 (どれか 1 つ):"),
    );
    expect(prompt).toMatch(
      /- return: .*マスターにしか決められない内容を含んでいても、こちらが先/u,
    );
  });

  // Leave to file an Issue was sent back for want of that Issue's URL.
  it("asks a URL of what exists only: what is to be made is identified by what it will be", () => {
    const one = {
      kind: "question",
      title: "検索が遅い件の Issue を起票してよいか",
      question: {
        markdown:
          "example/app に「検索が 3 秒かかる」という題で起票したい。中身は計測の結果。",
        at: 0,
      },
      links: [],
    } as unknown as Parameters<typeof screenerPrompt>[0];
    const prompt = screenerPrompt(one, 0, FACTS);
    expect(prompt).toContain(SUBJECT_IDENTIFIED.ja);
    expect(prompt).toContain(SEND_BACK_ASKS.ja);
    expect(prompt).toContain(NO_CARDS);
    // Nothing else in it wants a URL whatever the subject.
    expect(SCREENER_CRITERIA.selfContained.ja).not.toContain(
      "Issue や PR は URL で書かれ",
    );
    expect(SCREENER_ORDER.ja).not.toContain("URL");
  });

  it("checks a request to mute an event for a notice merely misread first", () => {
    const mute = {
      kind: "suppress_event",
      title: "CI の通知を止めたい",
      question: { markdown: "CI がとても長い", at: 0 },
      links: [],
      suppress: { event: "ci_failing", subject: "" },
    } as unknown as Parameters<typeof screenerPrompt>[0];
    expect(screenerPrompt(mute, 0, FACTS)).toContain(
      "通知を止める許しの問いは、まず通知の読み違いでないかを確かめる",
    );
    const plain = { ...mute, suppress: undefined } as unknown as Parameters<
      typeof screenerPrompt
    >[0];
    expect(screenerPrompt(plain, 0, FACTS)).not.toContain(
      "通知を止める許しの問いは",
    );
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
      FACTS,
    );
    expect(prompt).toContain("「要約:」");
    expect(prompt).toContain("題: 本番 DB を移行するか");
    expect(prompt).toContain("ボタン: 今夜 / 来週");
    expect(prompt).not.toContain("--option で選択肢を付けると");
  });

  it("is shown how it was sent back and what its raiser said to that, to think again: never the earlier words", () => {
    const asked = {
      kind: "question",
      title: "t",
      question: { markdown: "b", at: 1 },
      links: [],
      origin: "member",
    } as const;
    const prompt = screenerPrompt(
      {
        ...asked,
        returns: [
          { reason: "自分で決められる", reply: "必ず確認する決まりです" },
          { reason: "決まりの出どころがない", reply: "本文に書きました" },
        ],
      },
      0,
      FACTS,
    );
    expect(prompt).toContain(
      [
        "- スクリーナー: 自分で決められる",
        "- メンバー: 必ず確認する決まりです",
        "- スクリーナー: 決まりの出どころがない",
        "- メンバー: 本文に書きました",
      ].join("\n"),
    );
    expect(prompt).toContain("差し戻しを撤回して master か leader を選ぶ");
    expect(screenerPrompt(asked, 0, FACTS)).not.toContain("差し戻しの理由と");
  });

  it("sends back an earlier question with additions appended, for one rewritten ask", () => {
    const prompt = screenerPrompt(
      {
        kind: "question",
        title: "本番 DB を移行するか",
        question: { markdown: "今夜か来週か\n\n## 追記\n\nCI も通った", at: 0 },
        links: [],
      } as unknown as Parameters<typeof screenerPrompt>[0],
      0,
      FACTS,
    );
    expect(prompt).toContain("後から書き足した形");
    expect(prompt).toContain(
      "1 つの問いとして書き直し escalation new で新しく上げるよう書く",
    );
  });

  it("may suggest options for a question without buttons, never as a send-back", () => {
    const prompt = screenerPrompt(
      {
        kind: "question",
        title: "本番 DB を今夜移行するか",
        question: { markdown: "今夜か来週か", at: 0 },
        links: [],
      } as unknown as Parameters<typeof screenerPrompt>[0],
      0,
      FACTS,
    );
    expect(prompt).toContain(
      "理由の末尾に「--option で選択肢を付けるとマスターはボタンで答えられる」と添えてよい。これは提案で、差し戻す理由にはしない。",
    );
    expect(prompt).not.toContain("ボタン:");
  });
});
