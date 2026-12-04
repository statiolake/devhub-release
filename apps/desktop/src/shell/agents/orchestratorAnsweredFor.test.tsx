/**
 * A question the leader's screening passed to the person says so, by its
 * escalation id, and why.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PassedByScreening } from "./OrchestratorScreen";
import { questionWire, taskWire } from "./taskFixture";

describe("a question the leader's screening passed to the person", () => {
  it("says the screening passed it, by its !id, and why; shows nothing for a question never screened", () => {
    const html = renderToStaticMarkup(
      <PassedByScreening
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
    expect(html).toContain("Passed to you by the leader’s screening");
    expect(html).not.toContain("router");
    expect(html).toContain(">!9<");
    expect(html).not.toContain("%9");
    expect(html).toContain("本番のデータが戻せない");
    expect(html).not.toContain("素の質問");
  });
});
