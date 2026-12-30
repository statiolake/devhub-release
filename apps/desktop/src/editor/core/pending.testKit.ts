/**
 * A `PendingAnswer` the test settles by hand. `answer` and `fail` settle the
 * promise and then let its callbacks run (the engine hears an answer in a
 * microtask, as it does on the page), so a test awaits them.
 */

import { loopTurn } from "../../model/waiting.testKit";
import type { PendingAnswer } from "./pending";

export class FakePending<T> implements PendingAnswer<T> {
  readonly settled: Promise<T>;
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

  async answer(value: T): Promise<void> {
    this.resolve(value);
    await loopTurn();
  }

  async fail(message: string): Promise<void> {
    this.reject(new Error(message));
    await loopTurn();
  }
}
