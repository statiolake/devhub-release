/**
 * What made DevHub slow just now, kept as it happens: the slowest recent
 * interactions of the window (input to the next paint), the long frames
 * around them, the requests main answered meanwhile and how late main's own
 * event loop ran (`devhub --tell perf`). The person cannot make a slow
 * moment happen again on demand, so it is kept, and read when they say it
 * was slow.
 *
 * Cheap by design, never in the way: fixed rings of small records filled by
 * the browser's own performance entries (Event Timing, long animation
 * frames) and a stopwatch around each request; no I/O, nothing per event
 * beyond a push. It gates nothing.
 */

/** A fixed ring: the last `size` items, oldest first. */
export class Ring<T> {
  readonly #items: (T | undefined)[];
  #next = 0;

  constructor(readonly size: number) {
    this.#items = new Array<T | undefined>(size);
  }

  add(item: T): void {
    this.#items[this.#next] = item;
    this.#next = (this.#next + 1) % this.size;
  }

  /** Oldest first. */
  entries(): T[] {
    const out: T[] = [];
    for (let i = 0; i < this.size; i++) {
      const item = this.#items[(this.#next + i) % this.size];
      if (item !== undefined) out.push(item);
    }
    return out;
  }
}

/**
 * One interaction of a page (Event Timing): from the input to the paint
 * after its handlers, in ms. Times are ms since the epoch.
 */
export interface PerfInteraction {
  readonly at: number;
  /** The input: `pointerdown`, `click`, `keydown`, … */
  readonly kind: string;
  /** What it was on, in a few words (a region, an element's class). */
  readonly target: string;
  /** Input to next paint. */
  readonly total: number;
  /** Before its handlers ran: the page busy with something else. */
  readonly inputDelay: number;
  /** Its handlers. */
  readonly handlers: number;
  /** After its handlers to the paint: the rendering of what they changed. */
  readonly presentation: number;
}

/**
 * A long animation frame of a page (≥ 50 ms): how it was spent. Times are
 * ms since the epoch.
 */
export interface PerfFrame {
  readonly at: number;
  readonly duration: number;
  /** Scripts run in it (handlers, timers, IPC replies), summed. */
  readonly script: number;
  /** Style and layout. */
  readonly styleLayout: number;
  /** The rest of rendering: rAF callbacks and the update before style. */
  readonly render: number;
  /** Its longest script, where from. */
  readonly topScript?: string;
}

/** A request main answered (an `invoke`): which, when it came, how long it took. */
export interface PerfRequest {
  readonly at: number;
  readonly channel: string;
  readonly ms: number;
}

/** Main's event loop late by `lag` ms at `at` (a timer that fired late). */
export interface PerfLag {
  readonly at: number;
  readonly lag: number;
}

/** A page's rings, as it hands them to main. */
export interface PagePerf {
  readonly page: string;
  readonly interactions: readonly PerfInteraction[];
  readonly frames: readonly PerfFrame[];
}

/** Main's rings. */
export interface MainPerf {
  readonly requests: readonly PerfRequest[];
  readonly lags: readonly PerfLag[];
  /** Its event loop's delay since it started: percentiles, in ms. */
  readonly loop?: {
    readonly p50: number;
    readonly p99: number;
    readonly max: number;
  };
}

/** How many of the slowest interactions the report shows. */
export const PERF_SHOWN = 12;

const ms = (value: number): string => `${String(Math.round(value))}ms`;

function clock(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

/** What overlaps `[from, to]`. */
function within<T extends { readonly at: number }>(
  items: readonly T[],
  from: number,
  to: number,
  length: (item: T) => number,
): T[] {
  return items.filter((one) => one.at <= to && one.at + length(one) >= from);
}

/**
 * The report: the slowest recent interactions, slowest first, each with
 * where its time went — before its handlers, in them, in rendering; the
 * long frames inside it split into script, style and layout, and the rest
 * of rendering; the requests main answered meanwhile; main's lateness —
 * then main's event loop overall.
 */
export function formatPerfReport(
  pages: readonly PagePerf[],
  main: MainPerf,
  shown = PERF_SHOWN,
): string {
  const all = pages.flatMap((page) =>
    page.interactions.map((one) => ({ page: page.page, one, pageOf: page })),
  );
  const lines: string[] = [];
  if (all.length === 0) lines.push("記録された操作はまだありません。");
  else
    lines.push(
      `遅かった操作（入力から次の描画まで、遅い順に ${String(Math.min(shown, all.length))} 件 / 記録 ${String(all.length)} 件）:`,
    );
  const slowest = [...all]
    .sort((a, b) => b.one.total - a.one.total)
    .slice(0, shown);
  for (const { page, one, pageOf } of slowest) {
    const end = one.at + one.total;
    lines.push(
      `${clock(one.at)} ${one.kind} ${one.target} [${page}]: ${ms(one.total)} = 入力待ち ${ms(one.inputDelay)} + 処理 ${ms(one.handlers)} + 描画 ${ms(one.presentation)}`,
    );
    const frames = within(pageOf.frames, one.at, end, (f) => f.duration);
    for (const frame of frames)
      lines.push(
        `    長いフレーム ${ms(frame.duration)}: スクリプト ${ms(frame.script)}, スタイル/レイアウト ${ms(frame.styleLayout)}, 描画 ${ms(frame.render)}${frame.topScript === undefined ? "" : ` (最長: ${frame.topScript})`}`,
      );
    const requests = within(main.requests, one.at, end, (r) => r.ms);
    if (requests.length > 0) {
      const sum = requests.reduce((total, r) => total + r.ms, 0);
      const top = [...requests].sort((a, b) => b.ms - a.ms).slice(0, 3);
      lines.push(
        `    IPC ${String(requests.length)} 件 (main で計 ${ms(sum)}): ${top.map((r) => `${r.channel} ${ms(r.ms)}`).join(", ")}`,
      );
    }
    const lags = within(main.lags, one.at, end, () => 0);
    if (lags.length > 0)
      lines.push(
        `    main のイベントループ遅延 最大 ${ms(Math.max(...lags.map((l) => l.lag)))}`,
      );
  }
  const frames = pages.flatMap((page) => page.frames);
  if (frames.length > 0) {
    const worst = [...frames].sort((a, b) => b.duration - a.duration)[0]!;
    lines.push(
      `長いフレーム（50ms 以上）: ${String(frames.length)} 件、最長 ${ms(worst.duration)} (${clock(worst.at)})`,
    );
  }
  if (main.loop !== undefined)
    lines.push(
      `main のイベントループ遅延: 中央値 ${ms(main.loop.p50)}, p99 ${ms(main.loop.p99)}, 最大 ${ms(main.loop.max)}`,
    );
  const slowRequests = [...main.requests]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5);
  if (slowRequests.length > 0)
    lines.push(
      `main で遅かった IPC: ${slowRequests.map((r) => `${r.channel} ${ms(r.ms)} (${clock(r.at)})`).join(", ")}`,
    );
  return lines.join("\n");
}
