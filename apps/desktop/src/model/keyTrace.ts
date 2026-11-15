/**
 * The last keys, where each went: a ring of the last few hundred events on a
 * key's path — the page's keydown and composition, the pty host's routing of
 * it (the prefix held, a menu, a prompt or a popup taking it, keys held while
 * a binding is worked out), the tmux command sent and its reply, main's
 * choice between a Neovim overlay and the terminal. One ring per process
 * (the page, the pty host, main), dumped together by
 * `devhub --tell debug keys` the moment keys stop working: the person cannot
 * make it happen again on demand, so what happened is kept as it happens.
 *
 * Cheap by design: a fixed array, short strings, no I/O. Nothing typed is
 * kept beyond the key's name (a printable key is kept as `printable`, so a
 * dump never holds a password typed into a terminal).
 */

export interface KeyTraceEntry {
  /** Milliseconds since the epoch. */
  readonly t: number;
  /** Where on the path: `page`, `pty-host`, `main`, … */
  readonly at: string;
  readonly text: string;
}

export class KeyTrace {
  readonly #ring: (KeyTraceEntry | undefined)[];
  #next = 0;

  constructor(
    readonly size = 200,
    private readonly now: () => number = Date.now,
  ) {
    this.#ring = new Array<KeyTraceEntry | undefined>(size);
  }

  add(at: string, text: string): void {
    this.#ring[this.#next] = { t: this.now(), at, text: text.slice(0, 300) };
    this.#next = (this.#next + 1) % this.size;
  }

  /** Oldest first. */
  entries(): KeyTraceEntry[] {
    const out: KeyTraceEntry[] = [];
    for (let i = 0; i < this.size; i++) {
      const entry = this.#ring[(this.#next + i) % this.size];
      if (entry !== undefined) out.push(entry);
    }
    return out;
  }
}

/**
 * A key's name as the trace keeps it: named keys and chords as they are
 * (`C-a`, `M-x`, `Enter`, `F5`), a single printable character as
 * `printable` — which key it was is not kept, that it was typed is.
 */
export function traceKeyName(name: string): string {
  if ([...name].length === 1 && name !== " ") return "printable";
  return name;
}

/** Several rings' entries, merged by time, one line each. */
export function formatKeyTrace(entries: readonly KeyTraceEntry[]): string {
  return [...entries]
    .sort((a, b) => a.t - b.t)
    .map(
      (e) =>
        `${new Date(e.t).toISOString().slice(11, 23)} ${e.at.padEnd(9)} ${e.text}`,
    )
    .join("\n");
}
