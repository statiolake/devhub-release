import { describe, expect, it } from "vitest";
import {
  bareReferences,
  CONCERNS_HEAD,
  concernsBlock,
  stepFactsLine,
  screeningConcerns,
  urlsIn,
} from "./escalationBrief.js";
import { pendingSteps, type WorkflowState } from "./projectWorkflow.js";

const plain = {
  title: "本番の API キーを入れてほしい",
  body: "staging では通った。本番のキーがない。",
  links: [],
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

  it("puts the lines under the owner's heading", () => {
    expect(concernsBlock(["a", "b"])).toBe(`${CONCERNS_HEAD}\n- a\n- b`);
  });
});

// statiolake/project-items#349: a plain question on a task with steps not
// proceeded is shown what they gate, to be sent back to ask with --step.
describe("the steps not proceeded, put to whoever screens a plain question", () => {
  const states: WorkflowState[] = [
    { name: "work", work: "active", when: [], exit_approval: "review" },
    { name: "publish", work: "active", when: [], approval: "deliverable" },
    { name: "done", done: "auto", when: [] },
  ];
  const here = { kind: "matched" as const, state: states[0]! };

  it("names each step and the move it gates, and nothing once each is proceeded", () => {
    const pending = pendingSteps(states, here, () => false);
    expect(pending).toEqual([
      { step: "review", gates: "leave", state: "work" },
      { step: "deliverable", gates: "enter", state: "publish" },
    ]);
    expect(stepFactsLine(4, { kind: "pending", pending })).toMatch(
      /「review」\(今の状態「work」から出る\)、「deliverable」\(状態「publish」に入る\)[^]*escalation new --task 4 --step/u,
    );
    expect(pendingSteps(states, here, () => true)).toEqual([]);
    expect(pendingSteps(states, { kind: "notRead" }, () => false)).toEqual([]);
  });

  // statiolake/project-items#375: told nothing, the screener asked for
  // --step on a task with none, round in a circle.
  it("says in every case whether --step may be asked for: never with no step pending", () => {
    for (const facts of [
      { kind: "none" as const },
      { kind: "proceeded" as const },
      { kind: "unknown" as const, steps: [] },
    ])
      expect(stepFactsLine(4, facts)).toContain(
        "--step を付けて上げ直すよう求めてはいけない",
      );
    expect(stepFactsLine(4, { kind: "none" })).toContain(
      "%4 は工程 (承認の段) のないタスクです",
    );
    expect(stepFactsLine(4, { kind: "unknown", steps: ["review"] })).toContain(
      "「review」",
    );
  });
});
