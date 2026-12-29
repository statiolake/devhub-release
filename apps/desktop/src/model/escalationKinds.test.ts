import { taskId } from "./orchestrationIds.js";
import { linkId } from "./github.js";
import { mutes } from "./escalationKinds.js";
import { type RowKind, taskCondition, type Condition } from "./condition.js";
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
    question: {
      markdown: "Which?",
      at: 0,
      ...(options === undefined ? {} : { options }),
    },
    ...(recommendation === undefined
      ? {}
      : {
          recommendation: { text: "Go", reversible: true, ...recommendation },
        }),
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
  const PR = linkId("https://github.com/acme/app/pull/1");
  const mute = (event: RowKind) => ({ event, subject: PR });

  it("holds each event about that card, whatever its marks add, and no other card's", () => {
    const under = (card: string): Condition<"pr_under_closed_issue"> =>
      taskCondition("pr_under_closed_issue", taskId(1), {
        card: linkId(card),
        issue: linkId("https://github.com/acme/app/issues/2"),
      });
    const failing = (card: string, head?: string): Condition<"ci_failing"> =>
      taskCondition("ci_failing", taskId(1), {
        card: linkId(card),
        ...(head === undefined ? {} : { head }),
      });
    expect(mutes(mute("pr_under_closed_issue"), under(PR))).toBe(true);
    expect(mutes(mute("ci_failing"), failing(PR))).toBe(true);
    expect(mutes(mute("ci_failing"), failing(PR, "abc1234"))).toBe(true);
    expect(mutes(mute("conflict"), failing(PR))).toBe(false);
    expect(mutes(mute("ci_failing"), failing(`${PR}0`, "abc1234"))).toBe(false);
  });
});
