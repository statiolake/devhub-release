/**
 * The fakes of an answer that comes later (`pending.ts`), for the harness:
 * a `PendingAnswer` the test settles by hand, and a clock it moves.
 *
 * `answer` and `fail` settle the promise and then let its callbacks run
 * (the engine hears an answer in a microtask, as it does on the page), so
 * a test awaits them: `await p.answer(value)`.
 */

import type { EngineClock, PendingAnswer } from "./pending";

/** Let every callback of a settled promise run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

export class FakePending<T> implements PendingAnswer<T> {
  readonly settled: Promise<T>;
  /** How many times `cancel` was called. */
  cancelled = 0;
  private resolve!: (value: T) => void;
  private reject!: (error: Error) => void;

  constructor(
    readonly server = "fake-ls",
    readonly what = "定義",
  ) {
    this.settled = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }

  cancel(): void {
    this.cancelled++;
  }

  /** The server answers `value`. */
  async answer(value: T): Promise<void> {
    this.resolve(value);
    await flush();
  }

  /** The server answers with an error, in its words. */
  async fail(message: string): Promise<void> {
    this.reject(new Error(message));
    await flush();
  }
}

/** A clock the test moves (`tick`): timers fire in their order. */
export class FakeClock implements EngineClock {
  now = 0;
  readonly waitAfterMs = 320;
  private timers: { at: number; f: () => void; live: boolean }[] = [];

  after(ms: number, f: () => void): () => void {
    const timer = { at: this.now + ms, f, live: true };
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  }

  /** Move on by `ms`, firing every timer due. */
  tick(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      const due = this.timers
        .filter((t) => t.live && t.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.live = false;
      this.now = due.at;
      due.f();
    }
    this.now = until;
    this.timers = this.timers.filter((t) => t.live);
  }

  /** Timers still to fire. */
  get pending(): number {
    return this.timers.filter((t) => t.live).length;
  }
}
