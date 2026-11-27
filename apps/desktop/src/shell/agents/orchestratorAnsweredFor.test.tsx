/**
 * A question the router screened and passed to the person says who passed
 * it and why.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PassedByRouter } from "./OrchestratorScreen";
import { questionWire, taskWire } from "./taskFixture";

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
