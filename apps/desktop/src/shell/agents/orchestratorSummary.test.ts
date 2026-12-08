import { describe, expect, it } from "vitest";
import type { OrchestratorBoardWire } from "../../ipc/contract";
import { summaryGroups } from "./OrchestratorSummary";
import { taskWire } from "./taskFixture";

describe("the summary's counts", () => {
  it("counts a task whose cards are not read as Not read, never as Waiting", () => {
    const board = {
      answer: [],
      inProgress: [],
      waiting: [
        taskWire({ id: 1, state: "unread" }),
        taskWire({ id: 2, plan: { state: "waiting" } }),
      ],
      plan: { gates: [] },
    } as unknown as Pick<
      OrchestratorBoardWire,
      "answer" | "inProgress" | "waiting" | "plan"
    >;
    const waiting = summaryGroups(board).find((one) => one.name === "待機")!;
    const counts = Object.fromEntries(
      waiting.counts.map((one) => [one.label, one.count]),
    );
    expect(counts).toMatchObject({ 待機: 1, 未読込: 1 });
  });

  it("says no Not read count while every task's cards are read", () => {
    const board = {
      answer: [],
      inProgress: [],
      waiting: [taskWire({ id: 2, plan: { state: "waiting" } })],
      plan: { gates: [] },
    } as unknown as Pick<
      OrchestratorBoardWire,
      "answer" | "inProgress" | "waiting" | "plan"
    >;
    const waiting = summaryGroups(board).find((one) => one.name === "待機")!;
    expect(waiting.counts.map((one) => one.label)).not.toContain("未読込");
  });
});
