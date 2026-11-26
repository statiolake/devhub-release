import { describe, expect, it } from "vitest";
import {
  completionProblem,
  recordVerdict,
  reviewFrom,
  reviewStateWords,
  roundDone,
  withSkip,
  type TaskReview,
} from "./reviewLoop.js";

const solver = [{ agentId: "a", purpose: "solver" }];

describe("the review loop's states", () => {
  it("says 実装中, レビュー中, 差し戻し N 回目 and レビュー OK on the board", () => {
    let review: TaskReview | undefined;
    expect(reviewStateWords(review)).toBeUndefined();
    review = roundDone(undefined, "a", "done", 1);
    expect(reviewStateWords(review)).toBe("レビュー中");
    review = recordVerdict(review, "ng", "x", 2).review;
    expect(reviewStateWords(review)).toBe("差し戻し 1 回目");
    review = roundDone(review, "a", undefined, 3);
    review = recordVerdict(review, "ng", "y", 4).review;
    expect(reviewStateWords(review)).toBe("差し戻し 2 回目");
    review = roundDone(review, "a", undefined, 5);
    review = recordVerdict(review, "ok", undefined, 6).review;
    expect(reviewStateWords(review)).toBe("レビュー OK");
    expect(
      reviewStateWords({
        phase: "implementing",
        depth: "review_light",
        rounds: [],
      }),
    ).toBe("実装中");
    expect(reviewStateWords(withSkip(undefined, "h", "typo", 1))).toBe(
      "レビュー省略",
    );
  });

  it("stops at the limit, and gates the report until OK", () => {
    expect(completionProblem(1, solver, undefined)).toMatch(/no review yet/u);
    expect(
      completionProblem(1, [{ agentId: "a", purpose: "research" }], undefined),
    ).toBeUndefined();
    expect(completionProblem(1, [], undefined)).toBeUndefined();
    let review: TaskReview = roundDone(undefined, "a", undefined, 1);
    const outcomes: string[] = [];
    for (let at = 0; at < 2; at += 1) {
      const out = recordVerdict(review, "ng", "x", 2, 2);
      outcomes.push(out.kind);
      review = out.review;
      if (out.kind !== "stuck") review = roundDone(review, "a", undefined, 3);
    }
    expect(outcomes).toEqual(["rejected", "stuck"]);
    expect(completionProblem(1, solver, review)).toMatch(/stopped after 2 NG/u);
    expect(() =>
      recordVerdict(roundDone(undefined, "a", undefined, 1), "ng", " ", 2),
    ).toThrow(/findings/u);
  });

  it("reads back what it wrote", () => {
    const review = recordVerdict(
      roundDone(undefined, "a", "n", 1),
      "ng",
      "f",
      2,
    ).review;
    expect(reviewFrom(JSON.parse(JSON.stringify(review)))).toEqual(review);
    expect(reviewFrom({ phase: "nope" })).toBeUndefined();
  });
});
