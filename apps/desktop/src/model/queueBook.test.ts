import { describe, expect, it } from "vitest";
import { admitOf, queueBookOf, type BookTask } from "./queueBook.js";

const task = (id: number, more: Partial<BookTask> = {}): BookTask => ({
  id,
  done: false,
  pinned: false,
  answer: false,
  waiting: false,
  queuedStart: false,
  atWork: false,
  reserved: false,
  liveAgent: false,
  handling: false,
  ...more,
});

function random(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2 ** 31;
    return x / 2 ** 31;
  };
}

describe("the queue book", () => {
  it("counts a slot for exactly the tasks at work or admitted, whatever else holds (one count, by construction)", () => {
    const next = random(11);
    for (let round = 0; round < 500; round++) {
      const tasks = Array.from(
        { length: 1 + Math.floor(next() * 8) },
        (_, at) =>
          task(at + 1, {
            done: next() < 0.1,
            pinned: next() < 0.1,
            answer: next() < 0.3,
            waiting: next() < 0.2,
            queuedStart: next() < 0.2,
            atWork: next() < 0.4,
            reserved: next() < 0.1,
            liveAgent: next() < 0.5,
            handling: next() < 0.2,
            ...(next() < 0.3 ? { eventOrder: 1 + Math.floor(next() * 3) } : {}),
          }),
      );
      const book = queueBookOf({ tasks, limit: 2 });
      const processing = [...book.states]
        .filter(([, state]) => state.kind === "processing")
        .map(([id]) => id);
      expect(book.processing).toEqual(processing);
      // The slots: exactly the tasks at work or admitted, all 処理中; a
      // start given past them is 処理中 too, holding none.
      expect(book.running).toEqual(
        tasks
          .filter((one) => !one.done && (one.atWork || one.reserved))
          .map((one) => one.id),
      );
      for (const id of book.running) expect(processing).toContain(id);
      for (const id of processing)
        expect(book.running.includes(id) || book.startQueue.includes(id)).toBe(
          true,
        );
      // An agent at work on a task awaiting an answer holds a slot too.
      for (const one of tasks)
        if (!one.done && (one.atWork || one.reserved))
          expect(book.running).toContain(one.id);
      expect(book.over).toBe(book.running.length > 2);
      // Every open task in exactly one list.
      const lists = [
        book.processing,
        book.checking,
        book.answer,
        book.waiting,
        book.neglected,
      ].flat();
      expect(lists.sort((a, b) => a - b)).toEqual(
        tasks
          .filter((one) => !one.done)
          .map((one) => one.id)
          .sort((a, b) => a - b),
      );
    }
  });

  it("admits a start only with a slot free and its turn; a task holding one always; a pinned one past the slots", () => {
    const book = queueBookOf({
      limit: 2,
      tasks: [
        task(1, { atWork: true }),
        task(2, { answer: true, atWork: true }),
        task(3),
        task(4, { answer: true, liveAgent: true }),
        task(5, { pinned: true }),
      ],
    });
    // Task 2 waits for an answer and works: it holds a slot (2/2).
    expect(book.running).toEqual([1, 2]);
    expect(admitOf(book, 1, false).ok).toBe(true);
    expect(admitOf(book, 3, false)).toMatchObject({ ok: false });
    // A resume of a task awaiting an answer: held when full (project-items#50).
    expect(admitOf(book, 4, false)).toMatchObject({ ok: false });
    expect(admitOf(book, 5, true).ok).toBe(true);
  });

  // The master: saving, "0/2 of 3" — two slots free, three starts queued,
  // nothing ran, and nothing said why. The free slots were the turn of
  // tasks ahead in the plan order that nobody was starting.
  it("says which tasks hold the turn when a queued start is not admitted", () => {
    const book = queueBookOf({
      limit: 2,
      tasks: [
        task(5, { eventOrder: 1 }),
        task(7, { eventOrder: 2 }),
        task(9, { queuedStart: true }),
      ],
    });
    expect(book.free).toBe(2);
    expect(admitOf(book, 9, false)).toEqual({
      ok: false,
      why: "not its turn in the run queue: the free slots are for %5, %7 (実行枠 0/2)",
    });
  });

  it("gives one free slot to one start: the second asked together sees it taken", () => {
    const first = queueBookOf({ limit: 1, tasks: [task(1), task(2)] });
    expect(admitOf(first, 1, false).ok).toBe(true);
    // Admitted: reserved, 処理中 at once.
    const after = queueBookOf({
      limit: 1,
      tasks: [task(1, { reserved: true }), task(2)],
    });
    expect(after.states.get(1)?.kind).toBe("processing");
    expect(admitOf(after, 2, false)).toMatchObject({ ok: false });
  });
});
