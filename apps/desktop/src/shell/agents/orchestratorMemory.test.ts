/**
 * The left pane's memory keeps nothing of a task the board no longer shows
 * (`releaseOrchestratorMemory`): a done task holds nothing, and the unsent
 * answers that went with it are returned, to be said.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { EscalationWire, TaskWire } from "../../ipc/contract";
import {
  forgetOrchestratorMemory,
  memory,
  releaseOrchestratorMemory,
} from "./orchestratorMemory";

afterEach(() => forgetOrchestratorMemory());

/** What the pane keeps of task `id` and its escalation `id + 1000` as the person uses it. */
function used(id: number): void {
  memory.scroll.set(`task:${String(id)}`, { top: 120, entries: 2 });
  memory.instructions.set(id, "これも");
  memory.instructed.add(id);
  memory.pictures.set(`instruct ${String(id)}`, []);
  memory.drafts.set(id + 1000, {
    question: { id: id + 1000, taskId: id } as EscalationWire,
    text: "答え",
    parked: false,
  });
  memory.pictures.set(`answer ${String(id + 1000)}`, []);
}

const task = (id: number): TaskWire =>
  ({
    id,
    escalations: [{ id: id + 1000 } as EscalationWire],
  }) as unknown as TaskWire;

const sizes = () => ({
  scroll: memory.scroll.size,
  instructions: memory.instructions.size,
  instructed: memory.instructed.size,
  pictures: memory.pictures.size,
  drafts: memory.drafts.size,
});

describe("the pane's memory of finished work", () => {
  it("keeps only what the board shows: 500 finished tasks leave what 5 do", () => {
    const finish = (n: number) => {
      forgetOrchestratorMemory();
      for (let id = 1; id <= n; id++) {
        used(id);
        // Two open at a time; the rest finished and off the board.
        releaseOrchestratorMemory({
          revision: id,
          answer: [task(id)],
          inProgress: id > 1 ? [task(id - 1)] : [],
          waiting: [],
        });
      }
      return sizes();
    };
    const few = finish(5);
    const many = finish(500);
    expect(many).toEqual(few);
    expect(many).toEqual({
      scroll: 2,
      instructions: 2,
      instructed: 2,
      pictures: 4,
      drafts: 2,
    });
  });

  it("returns an unsent answer that went with its task, once", () => {
    used(1);
    used(2);
    const board = {
      revision: 3,
      answer: [task(2)],
      inProgress: [],
      waiting: [],
    };
    expect(
      releaseOrchestratorMemory(board).map((one) => one.question.id),
    ).toEqual([1001]);
    expect([...memory.drafts.keys()]).toEqual([1002]);
    expect([...memory.pictures.keys()].sort()).toEqual([
      "answer 1002",
      "instruct 2",
    ]);
    expect(releaseOrchestratorMemory(board)).toEqual([]);
  });

  it("keeps an unsent answer whose question left the board while its task is on it (held, it comes back)", () => {
    used(1);
    expect(
      releaseOrchestratorMemory({
        revision: 2,
        answer: [{ id: 1, escalations: [] } as unknown as TaskWire],
        inProgress: [],
        waiting: [],
      }),
    ).toEqual([]);
    expect(memory.drafts.get(1001)?.text).toBe("答え");
    expect(memory.pictures.has("answer 1001")).toBe(true);
  });

  it("lets nothing go on a board main has not published (the page's first, no orchestrator)", () => {
    used(1);
    const before = sizes();
    expect(
      releaseOrchestratorMemory({
        revision: 0,
        answer: [],
        inProgress: [],
        waiting: [],
      }),
    ).toEqual([]);
    expect(sizes()).toEqual(before);
  });
});
