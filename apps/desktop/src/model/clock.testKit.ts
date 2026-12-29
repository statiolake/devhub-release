import type { Clock } from "./clock.js";

/** A clock that moves only when the test says, and the timers on it. */
export class HandClock implements Clock {
  #now: number;
  readonly #timers = new Set<{ at: number; readonly run: () => void }>();

  constructor(now = 0) {
    this.#now = now;
  }

  readonly now = (): number => this.#now;

  readonly after = (ms: number, run: () => void): (() => void) => {
    const timer = { at: this.#now + ms, run };
    this.#timers.add(timer);
    return () => {
      this.#timers.delete(timer);
    };
  };

  /** How long each timer still runs, the next due first. */
  get waits(): readonly number[] {
    return [...this.#timers]
      .map((one) => one.at - this.#now)
      .sort((a, b) => a - b);
  }

  /** `ms` go by: each timer due runs at its time, those it sets too. */
  advance(ms: number): void {
    const until = this.#now + ms;
    for (;;) {
      const [due] = [...this.#timers]
        .filter((one) => one.at <= until)
        .sort((a, b) => a.at - b.at);
      if (due === undefined) break;
      this.#timers.delete(due);
      this.#now = Math.max(this.#now, due.at);
      due.run();
    }
    this.#now = until;
  }

  /** The time of day moves on by `ms`: a timer that came due runs late, as the clock next advances. */
  jump(ms: number): void {
    this.#now += ms;
  }

  /** `ms` go by in one step: what came due on the way runs at the end of it. */
  leap(ms: number): void {
    this.jump(ms);
    this.advance(0);
  }

  /** The machine sleeps for `ms`, which its timers do not count, as a Mac's. */
  sleep(ms: number): void {
    this.#now += ms;
    for (const timer of this.#timers) timer.at += ms;
  }
}
