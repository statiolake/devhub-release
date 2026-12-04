import { describe, expect, it } from "vitest";
import { bareReferences, releaseProblems, urlsIn } from "./escalationBrief.js";

describe("the release checks", () => {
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

  it("refuses words that point outside the report, in its title or body", () => {
    expect(
      releaseProblems({
        kind: "devhub_bug",
        title: "前回の件の続き",
        body: "上記タスクで話した案でよいか\n\n`前回` (コードの中は数えない)",
        links: [],
        attachments: 0,
      }),
    ).toEqual([
      expect.stringMatching(
        /^「前回」, 「上記タスク」 points outside the report/u,
      ),
    ]);
  });

  it("asks nothing more of a blocked_by_mechanism or a DevHub bug than to stand alone", () => {
    for (const kind of ["blocked_by_mechanism", "devhub_bug"] as const)
      expect(
        releaseProblems({
          kind,
          title: "本番の API キーを入れてほしい",
          body: "staging では通った。本番のキーがない。",
          links: [],
          attachments: 0,
        }),
      ).toEqual([]);
  });

  it("asks a proceed for evidence: an attachment, a code block or results", () => {
    const base = {
      kind: "proceed" as const,
      title: "決済リトライの修正のレビューを公開してよいか",
      body: "直した。",
      links: [],
      attachments: 0,
    };
    expect(releaseProblems(base)).toEqual([
      expect.stringMatching(/^a proceed needs evidence/u),
    ]);
    expect(releaseProblems({ ...base, attachments: 1 })).toEqual([]);
    expect(
      releaseProblems({ ...base, body: "直した。\n\n```\nok 12 tests\n```" }),
    ).toEqual([]);
    expect(
      releaseProblems({ ...base, body: "直した。\n\n## 実行結果\n全部通った" }),
    ).toEqual([]);
  });
});
