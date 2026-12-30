import { anEscalationId, aTaskId } from "../../model/ids.testKit";
import { afterEach, describe, expect, it } from "vitest";
import type { TaskWire } from "../../ipc/orchestratorBoard";
import {
  forgetOrchestratorMemory,
  boardDraftsHere,
  memory,
  releaseOrchestratorMemory,
} from "./orchestratorMemory";

import { draftHere, picturesAttached, wordsWritten } from "../draftBook";
import { questionWire, taskWire } from "./task.fixture";

afterEach(() => forgetOrchestratorMemory());

const picture = {
  id: "p-1",
  image: {
    mediaType: "image/png",
    source: { kind: "data", base64: "" },
    label: "image.png",
  },
} as const;

const answer = (id: number) =>
  ({
    kind: "escalation",
    escalationId: anEscalationId(id + 1000),
    taskId: aTaskId(id),
  }) as const;
const instruction = (id: number) =>
  ({ kind: "instruction", taskId: aTaskId(id) }) as const;

/** Task `id`, and its escalation `id + 1000`. */
function used(id: number): void {
  const taskId = aTaskId(id);
  const question = questionWire({ id: anEscalationId(id + 1000), taskId });
  memory.scroll.set(taskId, { top: 120, entries: 2 });
  memory.instructed.set(taskId, new Set());
  memory.questions.set(question.id, question);
  for (const [of, words] of [
    [answer(id), "答え"],
    [instruction(id), "これも"],
  ] as const) {
    wordsWritten(of, words);
    picturesAttached(of, [picture]);
  }
}

const task = (id: number): TaskWire =>
  taskWire({
    id: aTaskId(id),
    escalations: [questionWire({ id: anEscalationId(id + 1000) })],
  });

const sizes = () => ({
  scroll: memory.scroll.size,
  instructed: memory.instructed.size,
  questions: memory.questions.size,
  drafts: boardDraftsHere().length,
});

describe("the pane's memory of finished work", () => {
  it("keeps only what the board shows: 500 finished tasks leave what 5 do", () => {
    const finish = (n: number) => {
      forgetOrchestratorMemory();
      for (let id = 1; id <= n; id++) {
        used(id);
        releaseOrchestratorMemory({
          revision: id,
          tasks: [task(id), ...(id > 1 ? [task(id - 1)] : [])],
        });
      }
      return sizes();
    };
    const few = finish(5);
    const many = finish(500);
    expect(many).toEqual(few);
    expect(many).toEqual({
      scroll: 2,
      instructed: 2,
      questions: 2,
      drafts: 4,
    });
  });

  it("lets an unsent answer and an unsent instruction go with their task, and answers their pictures", () => {
    used(1);
    used(2);
    const board = {
      revision: 3,
      tasks: [task(2)],
    };
    expect(releaseOrchestratorMemory(board)).toEqual([picture, picture]);
    expect(boardDraftsHere().map(({ of }) => of)).toEqual([
      answer(2),
      instruction(2),
    ]);
    expect(releaseOrchestratorMemory(board)).toEqual([]);
  });

  it("lets an instruction of pictures alone go too", () => {
    picturesAttached(instruction(1), [picture]);
    expect(
      releaseOrchestratorMemory({
        revision: 1,
        tasks: [],
      }),
    ).toEqual([picture]);
    expect(boardDraftsHere()).toEqual([]);
  });

  it("keeps an unsent answer whose question left the board while its task is on it (held, it comes back)", () => {
    used(1);
    expect(
      releaseOrchestratorMemory({
        revision: 2,
        tasks: [taskWire({ id: aTaskId(1) })],
      }),
    ).toEqual([]);
    expect(draftHere(answer(1))).toEqual({
      at: answer(1),
      words: "答え",
      pictures: [picture],
    });
  });

  it("lets nothing go on a board main has not published (the page's first, no orchestrator)", () => {
    used(1);
    const before = sizes();
    expect(
      releaseOrchestratorMemory({
        revision: 0,
        tasks: [],
      }),
    ).toEqual([]);
    expect(sizes()).toEqual(before);
  });
});
