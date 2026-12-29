import { taskId } from "../../model/orchestrationIds";
import { describe, expect, it } from "vitest";
import { EMPTY_BOARD, type TaskWire } from "../../ipc/orchestratorBoard";
import { summaryCounts } from "./OrchestratorSummary";
import { taskWire } from "./task.fixture";

describe("the summary's counts", () => {
  const board = (tasks: readonly TaskWire[]) => ({ ...EMPTY_BOARD, tasks });

  it("are what calls the person and what runs: the person's, the members', the leaders'", () => {
    expect(summaryCounts(board([])).map((one) => one.text)).toEqual([
      "回答待ち",
      "メンバー 0",
      "リーダー 0",
    ]);
  });

  it("count a task that waits or whose cards are not read nowhere: the diagram says those", () => {
    const counts = summaryCounts(
      board([
        taskWire({ id: taskId(1), state: "unread" }),
        taskWire({ id: taskId(2), state: "waiting" }),
      ]),
    );
    expect(counts.map((one) => one.count)).toEqual([0, 0, 0]);
  });
});
