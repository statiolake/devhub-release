/**
 * A question DevHub's handler answered for the person is drawn on its task
 * as answered by DevHub, with the reason, the decision and the undo, so the
 * person sees it and can reverse it; the person's own answers are not.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnsweredForYou } from "./OrchestratorScreen";
import { questionWire, taskWire } from "./taskFixture";

describe("a question answered for the person", () => {
  it("shows DevHub (処理役) as the one who answered, with the reason, decision and undo", () => {
    const html = renderToStaticMarkup(
      <AnsweredForYou
        task={taskWire({
          id: 4,
          escalations: [
            questionWire({
              id: 7,
              taskId: 4,
              title: "期限を月曜にする",
              state: "answered",
              answer: {
                markdown: "はい (推奨どおり)",
                at: 1,
                by: {
                  kind: "handler",
                  agentId: "fork-3",
                  reason: "人は前に「月曜でよい」と答えた",
                  decision: "41",
                  undo: "期限を戻す",
                },
              },
            }),
            questionWire({
              id: 8,
              taskId: 4,
              title: "人が答えたもの",
              state: "answered",
              answer: { markdown: "はい", at: 2 },
            }),
          ],
        })}
      />,
    );
    expect(html).toContain("DevHub (処理役)");
    expect(html).toContain("期限を月曜にする");
    expect(html).toContain("人は前に「月曜でよい」と答えた");
    expect(html).toContain("decision 41");
    expect(html).toContain("取り消し: 期限を戻す");
    expect(html).not.toContain("人が答えたもの");
  });

  it("draws nothing when the person answered everything", () => {
    expect(
      renderToStaticMarkup(
        <AnsweredForYou
          task={taskWire({ id: 1, escalations: [questionWire()] })}
        />,
      ),
    ).toBe("");
  });
});
