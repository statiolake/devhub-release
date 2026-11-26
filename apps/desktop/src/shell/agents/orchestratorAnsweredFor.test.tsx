/**
 * A question DevHub's handler answered for the person is drawn on its task
 * as answered by DevHub, with the reason, the decision and the undo, so the
 * person sees it and can reverse it; the person's own answers are not.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AnsweredForYou, PassedByRouter } from "./OrchestratorScreen";
import { questionWire, taskWire } from "./taskFixture";

describe("a question answered for the person", () => {
  it("shows タスクリーダー as the one who answered, with the reason, decision and undo", () => {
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
    expect(html).toContain("タスクリーダー");
    expect(html).toContain("期限を月曜にする");
    expect(html).toContain("人は前に「月曜でよい」と答えた");
    expect(html).toContain("decision 41");
    expect(html).toContain("Undo: 期限を戻す");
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

describe("a question the router passed to the person", () => {
  it("says who passed it and why; shows nothing for a question never screened", () => {
    const html = renderToStaticMarkup(
      <PassedByRouter
        task={taskWire({
          id: 4,
          escalations: [
            questionWire({
              id: 9,
              taskId: 4,
              title: "本番を移行してよいか",
              state: "open",
              screened: { by: "orch-1", reason: "本番のデータが戻せない" },
            }),
            questionWire({ id: 10, taskId: 4, title: "素の質問" }),
          ],
        })}
      />,
    );
    expect(html).toContain("Passed to the person by the router");
    expect(html).toContain("本番のデータが戻せない");
    expect(html).not.toContain("素の質問");
  });
});
