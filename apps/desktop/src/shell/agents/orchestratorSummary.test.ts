import { describe, expect, it } from "vitest";
import type { OrchestratorBoardWire } from "../../ipc/contract";
import { summaryGroups } from "./OrchestratorSummary";
import { taskWire } from "./taskFixture";

describe("the summary's counts", () => {
  const board = (waiting: readonly unknown[]) =>
    ({
      answer: [],
      inProgress: [],
      waiting,
      plan: { gates: [] },
    }) as unknown as Pick<
      OrchestratorBoardWire,
      "answer" | "inProgress" | "waiting" | "plan"
    >;

  it("are what calls the person and what runs: the person's, the members', the leaders'", () => {
    expect(summaryGroups(board([])).map((one) => one.name)).toEqual([
      "マスター",
      "メンバー",
      "リーダー",
    ]);
  });

  it("count a task that waits or whose cards are not read nowhere: the diagram says those", () => {
    const groups = summaryGroups(
      board([
        taskWire({ id: 1, state: "unread" }),
        taskWire({ id: 2, plan: { state: "waiting" } }),
      ]),
    );
    const counts = groups.flatMap((one) => one.counts);
    expect(counts.map((one) => one.label)).not.toContain("読込中");
    expect(counts.map((one) => one.label)).not.toContain("待機");
    expect(counts.map((one) => one.count)).toEqual(counts.map(() => 0));
  });
});
