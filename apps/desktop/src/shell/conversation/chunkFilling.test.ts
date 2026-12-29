/**
 * The order a long conversation's chunks are filled in (`chunkFilling.ts`):
 * what the view opens on, what it comes near, and the rest from the end up;
 * and that a chunk filled stays filled whatever is added after it.
 */

import { describe, expect, it } from "vitest";
import {
  entryId,
  type EntryId,
  type TranscriptEntry,
} from "../../model/conversation";
import { type Chunk, ChunkFilling } from "./chunkFilling";

/** The chunk that starts with entry `c<index>`, of three entries. */
function chunk(index: number): Chunk {
  return {
    key: `c${index}` as EntryId,
    entries: ["", ".1", ".2"].map(
      (part) => ({ id: `c${index}${part}` }) as TranscriptEntry,
    ),
  };
}

function chunks(count: number): Chunk[] {
  return Array.from({ length: count }, (_, index) => chunk(index));
}

function filling(count: number) {
  const made = new ChunkFilling<Chunk>();
  made.draw(chunks(count));
  return made;
}

/** The keys of what is filled next, which is then filled. */
function step(made: ChunkFilling<Chunk>, openAt?: string): string[] {
  const { chunks: next } = made.next(openAt);
  made.fill(next);
  return next.map((each) => each.key);
}

/** Every step until all is filled. */
function steps(made: ChunkFilling<Chunk>): string[][] {
  const order: string[][] = [];
  while (!made.done) order.push(step(made));
  return order;
}

describe("the order the chunks are filled in", () => {
  it("is the last two together, then the rest from the end up, one at a time", () => {
    expect(steps(filling(5))).toEqual([["c3", "c4"], ["c2"], ["c1"], ["c0"]]);
  });

  it("is a short conversation's chunks all at once", () => {
    expect(steps(filling(1))).toEqual([["c0"]]);
    expect(steps(filling(2))).toEqual([["c0", "c1"]]);
  });

  it("is nothing to wait for where the view stood on an empty conversation: the first arrives filled", () => {
    const made = new ChunkFilling<Chunk>();
    made.draw([]);
    made.begin();
    made.draw(chunks(1));
    expect(made.opening).toBe(false);
    expect(made.done).toBe(true);
    // A past that comes whole is opened on as ever.
    const whole = new ChunkFilling<Chunk>();
    whole.begin();
    whole.draw(chunks(3));
    expect(steps(whole)).toEqual([["c1", "c2"], ["c0"]]);
  });

  it("opens on a kept place too, with the chunks beside it", () => {
    const made = filling(9);
    expect(step(made, "c3.1")).toEqual(["c2", "c3", "c4", "c7", "c8"]);
    expect(steps(made)).toEqual([["c6"], ["c5"], ["c1"], ["c0"]]);
  });

  it("opens at the end when the kept place's entry is gone", () => {
    expect(step(filling(5), "gone")).toEqual(["c3", "c4"]);
  });

  it("puts what the view has come near before the rest, together and with no turn to wait for", () => {
    const made = filling(8);
    step(made);
    made.see("c1" as EntryId, true);
    made.see("c2" as EntryId, true);
    expect(made.next(undefined).looked).toBe(true);
    expect(step(made)).toEqual(["c1", "c2"]);
    expect(made.next(undefined).looked).toBe(false);
    expect(step(made)).toEqual(["c5"]);
    // Gone from it again before it was filled: it has its turn as the others.
    made.see("c0" as EntryId, true);
    made.see("c0" as EntryId, false);
    expect(steps(made)).toEqual([["c4"], ["c3"], ["c0"]]);
  });
});

describe("a conversation that changes while it fills", () => {
  it("keeps what is filled, and fills what is added at the end as it is added", () => {
    const made = filling(5);
    step(made);
    made.draw(chunks(6));
    expect(made.has(chunk(5))).toBe(true);
    made.draw(chunks(7));
    expect(made.has(chunk(6))).toBe(true);
    // Counted from the end, c3 and c4 would be out of it by now.
    expect(made.has(chunk(3))).toBe(true);
    expect(made.has(chunk(4))).toBe(true);
    expect(steps(made)).toEqual([["c2"], ["c1"], ["c0"]]);
  });

  it("fills nothing that is added before it opens", () => {
    const made = filling(3);
    made.draw(chunks(4));
    expect(made.opening).toBe(true);
    expect(chunks(4).some((each) => made.has(each))).toBe(false);
    expect(step(made)).toEqual(["c2", "c3"]);
  });

  it("forgets a chunk that is taken away: one of its name is filled in its turn", () => {
    const made = filling(4);
    step(made);
    made.draw(chunks(2));
    expect(made.opening).toBe(true);
    expect(step(made)).toEqual(["c0", "c1"]);
  });

  it("names the chunk an entry waits in, and none once it is filled", () => {
    const made = filling(5);
    step(made);
    expect(made.unfilledWith(entryId("c1.2"))?.key).toBe("c1");
    expect(made.unfilledWith(entryId("c4.2"))).toBeUndefined();
    expect(made.unfilledWith(entryId("gone"))).toBeUndefined();
    made.fill();
    expect(made.done).toBe(true);
    expect(made.unfilledWith(entryId("c1.2"))).toBeUndefined();
  });
});
