/**
 * The last keys, where each went: a ring of the last few hundred events on a
 * key's path — the page's keydown and composition, the pty host's routing of
 * it (the prefix held, a menu, a prompt or a popup taking it, keys held while
 * a binding is worked out), the tmux command sent and its reply. One ring per process
 * (the page, the pty host, main), dumped together by
 * `devhub --tell debug keys` the moment keys stop working: the person cannot
 * make it happen again on demand, so what happened is kept as it happens.
 *
 * Cheap by design: a fixed array, short strings, no I/O. Nothing typed is
 * kept beyond the key's name (a printable key is kept as `printable`, so a
 * dump never holds a password typed into a terminal).
 */

import { timeOfDay } from "./clockTime.js";
import { cutTo } from "./cutText.js";
import { Ring } from "./perfRecord.js";

export interface KeyTraceEntry {
  /** Milliseconds since the epoch. */
  readonly t: number;
  /** Where on the path: `page`, `pty-host`, `main`, … */
  readonly at: string;
  readonly text: string;
}

export class KeyTrace {
  readonly #ring: Ring<KeyTraceEntry>;

  constructor(
    readonly size = 200,
    private readonly now: () => number = Date.now,
  ) {
    this.#ring = new Ring(size);
  }

  add(at: string, text: string): void {
    this.#ring.add({ t: this.now(), at, text: cutTo(text, 300) });
  }

  /** Oldest first. */
  entries(): KeyTraceEntry[] {
    return this.#ring.entries();
  }
}

/**
 * A key's name as the trace keeps it: named keys and chords as they are
 * (`<C-a>`, `<M-x>`, `<CR>`, `F5`), a single printable character as
 * `printable` — which key it was is not kept, that it was typed is.
 */
export function traceKeyName(name: string): string {
  if ([...name].length === 1) return "printable";
  return name;
}

/** Several rings' entries, merged by time, one line each. */
export function formatKeyTrace(entries: readonly KeyTraceEntry[]): string {
  return [...entries]
    .sort((a, b) => a.t - b.t)
    .map((e) => `${timeOfDay(e.t, "milliseconds")} ${e.at.padEnd(9)} ${e.text}`)
    .join("\n");
}
