/**
 * What made DevHub slow just now (`devhub --tell perf`), kept as it happens:
 * the person cannot make a slow moment happen again on demand, so it is read
 * when they say it was slow.
 *
 * Cheap by design, never in the way: fixed rings of small records filled by the
 * browser's own performance entries (Event Timing, long animation frames) and a
 * stopwatch around each request; no I/O, nothing per event beyond a push. It
 * gates nothing.
 */

import { timeOfDay } from "./clockTime.js";

/** It keeps the last `size` items. */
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

/** One interaction of a page (Event Timing). `at` is in ms since the epoch. */
export interface PerfInteraction {
  readonly at: number;
  /** `pointerdown`, `click`, `keydown`, … */
  readonly kind: string;
  /** What it was on, in a few words (a region, an element's class). */
  readonly target: string;
  /** From the input to the next paint. */
  readonly totalMs: number;
  /** Before its handlers ran: the page was busy with something else. */
  readonly inputDelayMs: number;
  readonly handlersMs: number;
  /** From its handlers to the paint: the rendering of what they changed. */
  readonly presentationMs: number;
}

/** A long animation frame of a page (≥ 50 ms). `at` is in ms since the epoch. */
export interface PerfFrame {
  readonly at: number;
  readonly durationMs: number;
  /** Of the scripts run in it (handlers, timers, IPC replies), summed. */
  readonly scriptMs: number;
  readonly styleLayoutMs: number;
  /** The rest of rendering: rAF callbacks and the update before style. */
  readonly renderMs: number;
  /** Its longest script, where from. */
  readonly topScript?: string;
}

/** A request main answered (an `invoke`). */
export interface PerfRequest {
  readonly at: number;
  readonly channel: string;
  readonly ms: number;
}

/** A timer of main's event loop that fired late. */
export interface PerfLag {
  readonly at: number;
  readonly lagMs: number;
}

export interface PagePerf {
  readonly page: string;
  readonly interactions: readonly PerfInteraction[];
  readonly frames: readonly PerfFrame[];
}

/** How late an event loop ran (`main/loopDelay.ts`), in ms. */
export interface LoopLateness {
  readonly p50: number;
  readonly p99: number;
  readonly max: number;
}

export interface MainPerf {
  readonly requests: readonly PerfRequest[];
  readonly lags: readonly PerfLag[];
  /** Its event loop's, since it started. */
  readonly loop?: LoopLateness;
}

export const PERF_SHOWN = 12;

const ms = (value: number): string => `${String(Math.round(value))}ms`;

/** What overlaps `[from, to]`. */
function within<T extends { readonly at: number }>(
  items: readonly T[],
  from: number,
  to: number,
  length: (item: T) => number,
): T[] {
  return items.filter((one) => one.at <= to && one.at + length(one) >= from);
}

/** The `most` that took longest, the longest first. */
const longest = <T extends { readonly ms: number }>(
  requests: readonly T[],
  most: number,
): T[] => [...requests].sort((a, b) => b.ms - a.ms).slice(0, most);

/**
 * The slowest recent interactions, slowest first, each with where its time
 * went, then main's event loop overall.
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
    .sort((a, b) => b.one.totalMs - a.one.totalMs)
    .slice(0, shown);
  for (const { page, one, pageOf } of slowest) {
    const end = one.at + one.totalMs;
    lines.push(
      `${timeOfDay(one.at, "milliseconds")} ${one.kind} ${one.target} [${page}]: ${ms(one.totalMs)} = 入力待ち ${ms(one.inputDelayMs)} + 処理 ${ms(one.handlersMs)} + 描画 ${ms(one.presentationMs)}`,
    );
    const frames = within(pageOf.frames, one.at, end, (f) => f.durationMs);
    for (const frame of frames)
      lines.push(
        `    長いフレーム ${ms(frame.durationMs)}: スクリプト ${ms(frame.scriptMs)}, スタイル/レイアウト ${ms(frame.styleLayoutMs)}, 描画 ${ms(frame.renderMs)}${frame.topScript === undefined ? "" : `（最長: ${frame.topScript}）`}`,
      );
    const requests = within(main.requests, one.at, end, (r) => r.ms);
    if (requests.length > 0) {
      const sum = requests.reduce((total, r) => total + r.ms, 0);
      const top = longest(requests, 3);
      lines.push(
        `    IPC ${String(requests.length)} 件（main で計 ${ms(sum)}）: ${top.map((r) => `${r.channel} ${ms(r.ms)}`).join(", ")}`,
      );
    }
    const lags = within(main.lags, one.at, end, () => 0);
    if (lags.length > 0)
      lines.push(
        `    main のイベントループ遅延 最大 ${ms(Math.max(...lags.map((l) => l.lagMs)))}`,
      );
  }
  const frames = pages.flatMap((page) => page.frames);
  if (frames.length > 0) {
    const worst = [...frames].sort((a, b) => b.durationMs - a.durationMs)[0]!;
    lines.push(
      `長いフレーム（50ms 以上）: ${String(frames.length)} 件、最長 ${ms(worst.durationMs)}（${timeOfDay(worst.at, "milliseconds")}）`,
    );
  }
  if (main.loop !== undefined)
    lines.push(
      `main のイベントループ遅延: 中央値 ${ms(main.loop.p50)}, p99 ${ms(main.loop.p99)}, 最大 ${ms(main.loop.max)}`,
    );
  const slowRequests = longest(main.requests, 5);
  if (slowRequests.length > 0)
    lines.push(
      `main で遅かった IPC: ${slowRequests.map((r) => `${r.channel} ${ms(r.ms)}（${timeOfDay(r.at, "milliseconds")}）`).join(", ")}`,
    );
  return lines.join("\n");
}
