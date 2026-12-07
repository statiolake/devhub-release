/**
 * The left pane's memory keeps nothing of a task or an escalation the board
 * no longer shows (`releaseOrchestratorMemory`): a done task holds nothing.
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
  memory.drafts.set(id + 1000, "答え");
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

  it("says when an unsent answer went, once", () => {
    used(1);
    used(2);
    const board = {
      revision: 3,
      answer: [task(2)],
      inProgress: [],
      waiting: [],
    };
    expect(releaseOrchestratorMemory(board)).toBe(true);
    expect([...memory.drafts.keys()]).toEqual([1002]);
    expect([...memory.pictures.keys()].sort()).toEqual([
      "answer 1002",
      "instruct 2",
    ]);
    expect(releaseOrchestratorMemory(board)).toBe(false);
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
    ).toBe(false);
    expect(sizes()).toEqual(before);
  });
});
