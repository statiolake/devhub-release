import { describe, expect, it } from "vitest";
import {
  bareReferences,
  CONCERNS_HEAD,
  concernsBlock,
  screeningConcerns,
  urlsIn,
} from "./escalationBrief.js";

const plain = {
  kind: "question" as const,
  title: "本番の API キーを入れてほしい",
  body: "staging では通った。本番のキーがない。",
  links: [],
  attachments: 0,
  ownPulls: [],
};

describe("the pre-checks: suspicions put to the screener, never a refusal", () => {
  it("finds references by number that no URL points at", () => {
    const text =
      "PR 1234 と PR #55、Issue 7、#12、`#99`、[PR 8](https://github.com/a/b/pull/8)、https://x.test/#3";
    expect(bareReferences(text, urlsIn(text))).toEqual([
      "PR 1234",
      "PR #55",
      "Issue 7",
      "#12",
    ]);
    expect(
      bareReferences(text, [
        ...urlsIn(text),
        "https://github.com/a/b/pull/1234",
        "https://github.com/a/b/pull/55",
        "https://github.com/a/b/issues/7",
        "devhub:escalation/12",
      ]),
    ).toEqual([]);
    // An escalation's devhub: link answers for #12, never for PR 12.
    expect(bareReferences("PR 12", ["devhub:escalation/12"])).toEqual([
      "PR 12",
    ]);
  });

  it("asks about words that point outside the report, in its title or body, one line each", () => {
    expect(
      screeningConcerns({
        ...plain,
        title: "前回の件の続き",
        body: "上記タスクで話した案でよいか\n\n`前回` (コードの中は数えない)",
      }),
    ).toEqual([
      "「前回」とありますが、マスターはこの報告だけを読みます。何を指すかがこの中に書かれていますか？",
      "「上記タスク」とありますが、マスターはこの報告だけを読みます。何を指すかがこの中に書かれていますか？",
    ]);
  });

  it("asks whether a number is the member's own pull request, in the title and in the body", () => {
    const lines = screeningConcerns({
      ...plain,
      title: "PR 123 をマージしてよいか",
      body: "123 の CI が通った。PR 123 をマージしたい。#9 も見た。",
      ownPulls: ["123"],
    });
    expect(lines[0]).toBe(
      "題に「PR 123」とかいてありますが、これは自分自身の PR 123 をさしていませんか？マスターは題を最初に読むので、何の件かが言葉で書かれているか確かめてください。",
    );
    expect(lines).toContain(
      "本文に「PR 123」とかいてありますが、これは自分自身の PR 123 をさしていませんか？URL がなくてもマスターがたどれますか？",
    );
    expect(lines).toContain(
      "本文の「#9」には URL がありません。マスターがどれのことかたどれますか？",
    );
  });

  it("finds nothing in a plain question that stands alone", () => {
    expect(screeningConcerns(plain)).toEqual([]);
    expect(concernsBlock([])).toBe("");
  });

  it("asks a step's approval for its evidence: an attachment, a code block or results answer it", () => {
    const base = {
      ...plain,
      kind: "approval" as const,
      title: "決済リトライの修正のレビューを公開してよいか",
      body: "直した。",
    };
    expect(screeningConcerns(base)).toEqual([
      expect.stringMatching(/^工程の承認ですが、証拠/u),
    ]);
    expect(screeningConcerns({ ...base, attachments: 1 })).toEqual([]);
    expect(
      screeningConcerns({
        ...base,
        body: "直した。\n\n```\nok 12 tests\n```",
      }),
    ).toEqual([]);
    expect(
      screeningConcerns({
        ...base,
        body: "直した。\n\n## 実行結果\n全部通った",
      }),
    ).toEqual([]);
  });

  it("puts the lines under the owner's heading", () => {
    expect(concernsBlock(["a", "b"])).toBe(`${CONCERNS_HEAD}\n- a\n- b`);
  });
});
