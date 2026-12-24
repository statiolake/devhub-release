import { mutes } from "./escalationKinds.js";
import { cardMarks, type RowKind } from "./condition.js";
import { describe, expect, it } from "vitest";
import {
  OK_REPLY,
  YES_REPLY,
  approveAnswer,
  escalationAnswers,
  escalationQuickReplies,
  type EscalationKind,
} from "./escalationKinds.js";

describe("an escalation's answers, by role", () => {
  const asked = (
    kind: EscalationKind,
    options: readonly string[] | undefined,
    recommendation?: { readonly option?: string },
  ) => ({
    kind,
    question: options === undefined ? {} : { options },
    ...(recommendation === undefined ? {} : { recommendation }),
  });

  it("names the answer that approves, for the kinds that ask a yes of their own", () => {
    expect(approveAnswer("approval")).toBe("すすめてよい");
    expect(approveAnswer("done")).toBe("完了");
    expect(approveAnswer("suppress_event")).toBe("通知を止めてよい");
    for (const kind of [
      "question",
      "usage_limit",
      "browser_handover",
      "credential_question",
    ] as const)
      expect(approveAnswer(kind)).toBeUndefined();
    // The quick replies are the escalation's options, as it was shown.
    expect(escalationQuickReplies(asked("question", ["A", "B"]))).toEqual([
      "A",
      "B",
    ]);
  });

  it("gives a question with no options and no recommendation one quick reply, 「OK」", () => {
    expect(OK_REPLY).toBe("OK");
    expect(escalationQuickReplies(asked("question", undefined))).toEqual([
      OK_REPLY,
    ]);
    expect(escalationQuickReplies(asked("question", []))).toEqual([OK_REPLY]);
    // A recommendation with no option of its own is 「はい」: no 「OK」 beside it.
    expect(escalationQuickReplies(asked("question", undefined, {}))).toEqual([
      YES_REPLY,
    ]);
    expect(escalationAnswers(asked("question", undefined))).toEqual({
      default: undefined,
      alternatives: [OK_REPLY],
    });
  });

  it("goes on with the recommended answer, else the approving one; the rest are alternatives in their order", () => {
    expect(
      escalationAnswers(asked("approval", ["すすめてよい", "直してほしい"])),
    ).toEqual({ default: "すすめてよい", alternatives: ["直してほしい"] });
    expect(
      escalationAnswers(
        asked("approval", ["すすめてよい", "直してほしい"], {
          option: "直してほしい",
        }),
      ),
    ).toEqual({ default: "直してほしい", alternatives: ["すすめてよい"] });
    expect(escalationAnswers(asked("question", ["A", "B"], {}))).toEqual({
      default: YES_REPLY,
      alternatives: ["A", "B"],
    });
    expect(escalationAnswers(asked("question", ["A", "B"]))).toEqual({
      default: undefined,
      alternatives: ["A", "B"],
    });
  });
});

describe("a mute of one card", () => {
  const PR = "https://github.com/acme/app/pull/1";
  const mute = (event: RowKind) => ({ event, subject: PR });

  it("holds each event about that card, whatever its marks add, and no other card's", () => {
    for (const marks of [
      cardMarks(PR),
      cardMarks(PR, { at: "abc1234" }),
      cardMarks(PR, { with: "https://github.com/acme/app/issues/2" }),
    ]) {
      expect(
        mutes(mute("pr_under_closed_issue"), {
          kind: "pr_under_closed_issue",
          marks,
        }),
      ).toBe(true);
      expect(mutes(mute("conflict"), { kind: "ci_failing", marks })).toBe(
        false,
      );
    }
    expect(
      mutes(mute("ci_failing"), {
        kind: "ci_failing",
        marks: `${PR}0@abc1234`,
      }),
    ).toBe(false);
  });
});
