/**
 * What the page draws and only main knows of (which words name files, which
 * numbers are pull requests): asked about in batches, and remembered. Each
 * thing drawn in a tick is asked about in one request; a thing asked about is
 * not asked about again while its answer is on the way. What was known
 * stands until an answer says otherwise, and only then are its readers
 * drawn again.
 *
 * A reader is told of its own thing and no other: a long transcript has
 * thousands, and waking all of them for every answer drew each of them again
 * to find the few that changed.
 *
 * What is asked, when an answer is old, and what stands for one that could
 * not be had are the asker's (`PathLinks`, `ItemKinds`).
 */

import { KeyedListeners } from "../../model/listeners";

/** One request: things of one group, answered in their order. */
interface Asking<Thing, Answer> {
  readonly resolve: (things: readonly Thing[]) => Promise<readonly Answer[]>;
  /** At most this many things in one request. */
  readonly batch: number;
  /** Things of different groups are not asked about in one request; nothing: all are of one. */
  readonly groupOf?: (thing: Thing) => unknown;
  /** What stands for the answer of a request that failed, which is said once for all of it. */
  readonly unanswered: Answer;
  /** What the things are, for the failure: "paths the conversation". */
  readonly what: string;
  readonly reportFailure: (error: unknown) => void;
  readonly now?: () => number;
}

/** What is known of a thing, and since when. */
interface Known<Answer> {
  readonly answer: Answer;
  readonly at: number;
}

export class AskedInBatches<Thing, Answer> {
  readonly #known = new Map<string, Known<Answer>>();
  readonly #queued = new Map<string, Thing>();
  readonly #asking = new Set<string>();
  readonly #listeners = new KeyedListeners<string, () => void>();
  readonly #how: Asking<Thing, Answer>;

  constructor(how: Asking<Thing, Answer>) {
    this.#how = how;
  }

  /** What is known of `key`, and since when; nothing until it is answered. */
  known(key: string): Known<Answer> | undefined {
    return this.#known.get(key);
  }

  /** Everything known, by key. */
  all(): Iterable<readonly [string, Pick<Known<Answer>, "answer">]> {
    return this.#known;
  }

  /** `answer` is what `key` is, unasked. */
  tell(key: string, answer: Answer): void {
    const before = this.#known.get(key);
    this.#known.set(key, { answer, at: this.#now() });
    if (before === undefined || before.answer !== answer)
      this.#listeners.tell(key);
  }

  /** What was known of `key` is no more. */
  forget(key: string): void {
    if (this.#known.delete(key)) this.#listeners.tell(key);
  }

  /** Ask about `thing` in the next batch, unless it is being asked about. */
  ask(key: string, thing: Thing): void {
    if (this.#asking.has(key)) return;
    this.#asking.add(key);
    this.#queued.set(key, thing);
    if (this.#queued.size === 1) queueMicrotask(() => this.#flush());
  }

  /** `listener` is called when what is known of `key` may have changed. */
  subscribe(key: string, listener: () => void): () => void {
    return this.#listeners.add(key, listener);
  }

  #now(): number {
    return (this.#how.now ?? Date.now)();
  }

  #flush(): void {
    const { batch, groupOf } = this.#how;
    const groups = new Map<unknown, [string, Thing][]>();
    for (const entry of this.#queued) {
      const group = groupOf?.(entry[1]);
      const own = groups.get(group);
      if (own === undefined) groups.set(group, [entry]);
      else own.push(entry);
    }
    this.#queued.clear();
    for (const entries of groups.values())
      for (let at = 0; at < entries.length; at += batch)
        void this.#answer(entries.slice(at, at + batch));
  }

  async #answer(entries: readonly (readonly [string, Thing])[]): Promise<void> {
    const { resolve, unanswered, what, reportFailure } = this.#how;
    let answers: readonly Answer[];
    try {
      answers = await resolve(entries.map(([, thing]) => thing));
      if (answers.length !== entries.length)
        throw new Error(
          `main answered ${String(answers.length)} of ${String(entries.length)} ${what} asked about`,
        );
    } catch (error: unknown) {
      answers = entries.map(() => unanswered);
      reportFailure(error);
    }
    entries.forEach(([key], index) => {
      this.#asking.delete(key);
      this.tell(key, answers[index]!);
    });
  }
}
