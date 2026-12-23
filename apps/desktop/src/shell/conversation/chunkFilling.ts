/**
 * Which of a conversation's chunks are filled, and which are filled next
 * (`entryChunks.tsx`): what is looked at first, whatever the length.
 *
 * Every chunk stands in the document from the first frame. Its entries are
 * put in it later, in this order:
 *
 * - First the last two chunks, together with the one a kept place is in and
 *   the ones beside it: what the view opens on.
 * - Then those the view has come near, together, as soon as it has.
 * - Then the rest, from the end up, one at a time, each at its turn
 *   (`fillingTurn`).
 *
 * What arrives after that is drawn as it arrives: a chunk added after a
 * filled one, or the first of a conversation the view stood on empty, is
 * filled from its first draw. A chunk filled stays filled,
 * whatever is added or taken away around it: chunks are told apart by their
 * key, never counted from the end.
 */

import type { EntryId, TranscriptEntry } from "../../model/conversation";
import { nextTask } from "./nextTask";

/** What the order is read from. */
export interface Chunk {
  readonly key: EntryId;
  readonly entries: readonly TranscriptEntry[];
}

/** What is filled next, together. */
export interface Slice<C> {
  readonly chunks: readonly C[];
  /** The view is on them: they are filled as soon as they can be. */
  readonly looked: boolean;
}

export class ChunkFilling<C extends Chunk> {
  #chunks: readonly C[] = [];
  readonly #filled = new Set<EntryId>();
  readonly #near = new Set<EntryId>();
  /** The view stands on a conversation with nothing in it. */
  #begun = false;

  /**
   * The view has opened on a conversation read to its end that holds
   * nothing: what comes first in it arrives, and is not a past to open on.
   */
  begin(): void {
    if (this.#chunks.length === 0) this.#begun = true;
  }

  /** The chunks as they are now. */
  draw(chunks: readonly C[]): void {
    this.#chunks = chunks;
    const keys = new Set(chunks.map((chunk) => chunk.key));
    for (const known of [this.#filled, this.#near])
      for (const key of known) if (!keys.has(key)) known.delete(key);
    const last = chunks[chunks.length - 1];
    const before = chunks[chunks.length - 2];
    if (last === undefined) return;
    if (before === undefined ? this.#begun : this.has(before))
      this.#filled.add(last.key);
    this.#begun = false;
  }

  has(chunk: Chunk): boolean {
    return this.#filled.has(chunk.key);
  }

  /** Whether nothing is filled yet: the next to be are what the view opens on. */
  get opening(): boolean {
    return this.#filled.size === 0;
  }

  get done(): boolean {
    return this.#chunks.every((chunk) => this.has(chunk));
  }

  /** The view came near the chunk named `key`, or went away from it. */
  see(key: EntryId, near: boolean): void {
    if (near) this.#near.add(key);
    else this.#near.delete(key);
  }

  /** Whether the view is near `chunk`. */
  sees(chunk: Chunk): boolean {
    return this.#near.has(chunk.key);
  }

  /**
   * What is filled next. `openAt` is the entry the view opens on, when that
   * is not the end.
   */
  next(openAt: string | undefined): Slice<C> {
    const chunks = this.#chunks;
    if (this.opening) {
      const at = openAt === undefined ? -1 : this.#indexOf(openAt);
      return {
        chunks: chunks.filter(
          (_, index) =>
            index >= chunks.length - 2 ||
            (at >= 0 && Math.abs(index - at) <= 1),
        ),
        looked: true,
      };
    }
    const left = chunks.filter((chunk) => !this.has(chunk));
    const near = left.filter((chunk) => this.#near.has(chunk.key));
    return near.length > 0
      ? { chunks: near, looked: true }
      : { chunks: left.slice(-1), looked: false };
  }

  #indexOf(entry: string): number {
    return this.#chunks.findIndex((chunk) =>
      chunk.entries.some((each) => each.id === entry),
    );
  }

  /** The chunk the top-level `entry` is in, when it is not filled. */
  unfilledWith(entry: string): C | undefined {
    const chunk = this.#chunks[this.#indexOf(entry)];
    return chunk === undefined || this.has(chunk) ? undefined : chunk;
  }

  fill(chunks: readonly Chunk[] = this.#chunks): void {
    for (const chunk of chunks) this.#filled.add(chunk.key);
  }
}

const waiting: (() => void)[] = [];

function serveNext(): void {
  requestAnimationFrame(() =>
    nextTask(() => {
      waiting.shift()?.();
      if (waiting.length > 0) serveNext();
    }),
  );
}

/**
 * A turn at filling: one a frame for the whole document, however many
 * conversations are filling in it, in a task of its own after the frame is
 * drawn, so the keys and the drawing of everything else go in between.
 */
export function fillingTurn(): Promise<void> {
  return new Promise((resolve) => {
    waiting.push(resolve);
    if (waiting.length === 1) serveNext();
  });
}
