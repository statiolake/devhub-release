/** What a browser says of the sizes it laid out, as the test says it. */

/**
 * A ResizeObserver whose callbacks the test runs, installed until
 * `restore`: jsdom lays nothing out, so "the browser laid this out at another
 * size" is the test's to say (`resized`).
 */
export function fakeResizeObserver(): {
  /** Every observer watching `target` is told it resized. */
  resized(target: Element): void;
  /** Whether something watches `target` in `box`. */
  watches(target: Element, box?: ResizeObserverBoxOptions): boolean;
  restore(): void;
} {
  const observers: {
    readonly callback: () => void;
    readonly watched: {
      target: Element;
      box: ResizeObserverBoxOptions | undefined;
    }[];
  }[] = [];
  const original = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    private readonly entry: (typeof observers)[number];
    constructor(callback: ResizeObserverCallback) {
      this.entry = {
        callback: () => {
          callback([], this);
        },
        watched: [],
      };
      observers.push(this.entry);
    }
    observe(target: Element, options?: ResizeObserverOptions) {
      this.entry.watched.push({ target, box: options?.box });
    }
    unobserve() {}
    disconnect() {
      this.entry.watched.length = 0;
    }
  };
  return {
    resized(target) {
      for (const each of observers) {
        if (each.watched.some((watched) => watched.target === target)) {
          each.callback();
        }
      }
    },
    watches(target, box) {
      return observers.some((each) =>
        each.watched.some(
          (watched) => watched.target === target && watched.box === box,
        ),
      );
    },
    restore() {
      globalThis.ResizeObserver = original;
    },
  };
}
