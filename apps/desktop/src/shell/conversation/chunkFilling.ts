/**
 * Which of a conversation's chunks are filled, and which are filled next: what
 * is looked at first, whatever the length
 * (`docs/decisions/long-conversations.md`, record 1).
 *
 * A chunk filled stays filled, whatever is added or taken away around it:
 * chunks are told apart by their key, never counted from the end.
 */

import type { EntryId } from "../../model/conversation";
import type { EntryChunk } from "./entryChunks";
import { afterPaint } from "./nextTask";

export type Chunk = Pick<EntryChunk, "key" | "entries">;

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
  #begun = false;

  /**
   * The view has opened on a conversation read to its end that holds
   * nothing: what comes first in it arrives, and is not a past to open on.
   */
  begin(): void {
    if (this.#chunks.length === 0) this.#begun = true;
  }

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

  sees(chunk: Chunk): boolean {
    return this.#near.has(chunk.key);
  }

  /** `openAt` is the entry the view opens on, when that is not the end. */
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
    const near = left.filter((chunk) => this.sees(chunk));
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
  unfilledWith(entryId: EntryId): C | undefined {
    const chunk = this.#chunks[this.#indexOf(entryId)];
    return chunk === undefined || this.has(chunk) ? undefined : chunk;
  }

  fill(chunks: readonly Chunk[] = this.#chunks): void {
    for (const chunk of chunks) this.#filled.add(chunk.key);
  }
}

const waiting: (() => void)[] = [];

function serveNext(): void {
  afterPaint(() => {
    waiting.shift()?.();
    if (waiting.length > 0) serveNext();
  });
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
