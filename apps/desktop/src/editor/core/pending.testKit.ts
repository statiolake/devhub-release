/**
 * The fakes of an answer that comes later (`pending.ts`), for the harness:
 * a `PendingAnswer` the test settles by hand.
 *
 * `answer` and `fail` settle the promise and then let its callbacks run
 * (the engine hears an answer in a microtask, as it does on the page), so
 * a test awaits them: `await p.answer(value)`.
 */

import { loopTurn } from "../../model/waiting.testKit";
import type { PendingAnswer } from "./pending";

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
    await loopTurn();
  }

  /** The server answers with an error, in its words. */
  async fail(message: string): Promise<void> {
    this.reject(new Error(message));
    await loopTurn();
  }
}
