/**
 * This page's half of the perf record (`model/perfRecord.ts`): each
 * interaction slower than a frame, from its input to the next paint (the
 * browser's Event Timing), and each long animation frame with where its
 * time went. Always on, in fixed rings filled by the browser's own entries;
 * main reads them (`window.__devhubPerf`) for `devhub --tell perf`.
 */

import { keyOfRegion, regionOf } from "./window/focusAt.js";
import {
  Ring,
  type PagePerf,
  type PerfFrame,
  type PerfInteraction,
} from "../model/perfRecord";

/** An interaction quicker than this is no news (Event Timing's own floor is 16 ms). */
const KEPT_INTERACTION_MS = 40;

const interactions = new Ring<PerfInteraction>(200);
const frames = new Ring<PerfFrame>(200);

declare global {
  interface Window {
    __devhubPerf?: () => PagePerf;
  }
}

/** What an input was on, in a few words: its region and its element. */
function describe(target: Node | null): string {
  if (!(target instanceof Element)) return "?";
  const region = keyOfRegion(regionOf(target))
    ?.split(":")
    .slice(0, 3)
    .filter((one) => !/^[0-9a-f-]{20,}$/u.test(one))
    .join(":");
  const own =
    target.getAttribute("role") ??
    (typeof target.className === "string"
      ? target.className.split(" ")[0]
      : undefined) ??
    target.tagName.toLowerCase();
  return region === undefined || region === "" ? own : `${region} ${own}`;
}

interface EventTiming extends PerformanceEntry {
  readonly processingStart: number;
  readonly processingEnd: number;
  readonly interactionId?: number;
  readonly target?: Node | null;
}

interface AnimationFrameTiming extends PerformanceEntry {
  readonly renderStart: number;
  readonly styleAndLayoutStart: number;
  readonly scripts: readonly {
    readonly duration: number;
    readonly sourceURL?: string;
    readonly sourceFunctionName?: string;
    readonly invoker?: string;
  }[];
}

function observe(
  type: string,
  take: (entries: readonly PerformanceEntry[]) => void,
): void {
  try {
    new PerformanceObserver((list) => {
      take(list.getEntries());
    }).observe({ type, buffered: false, durationThreshold: 16 } as never);
  } catch {
    // A browser without the entry type records nothing of it.
  }
}

function start(): void {
  const origin = performance.timeOrigin;
  observe("event", (entries) => {
    // One record per interaction (a press is pointerdown, pointerup and
    // click; a key keydown and keyup): its longest event. Hover and the
    // like are not interactions (`interactionId` 0).
    const longest = new Map<number, EventTiming>();
    for (const entry of entries) {
      const one = entry as EventTiming;
      const id = one.interactionId ?? 0;
      if (id === 0 || one.duration < KEPT_INTERACTION_MS) continue;
      const had = longest.get(id);
      if (had === undefined || one.duration > had.duration)
        longest.set(id, one);
    }
    for (const one of longest.values()) add(one);
  });
  const add = (one: EventTiming): void => {
    const end = one.startTime + one.duration;
    interactions.add({
      at: origin + one.startTime,
      kind: one.name,
      target: describe(one.target ?? null),
      totalMs: one.duration,
      inputDelayMs: Math.max(0, one.processingStart - one.startTime),
      handlersMs: Math.max(0, one.processingEnd - one.processingStart),
      presentationMs: Math.max(0, end - one.processingEnd),
    });
  };
  observe("long-animation-frame", (entries) => {
    for (const entry of entries) frame(entry as AnimationFrameTiming);
  });
  function frame(one: AnimationFrameTiming): void {
    const end = one.startTime + one.duration;
    const script = one.scripts.reduce((sum, s) => sum + s.duration, 0);
    const top = [...one.scripts].sort((a, b) => b.duration - a.duration)[0];
    const styleAt = one.styleAndLayoutStart > 0 ? one.styleAndLayoutStart : end;
    const renderAt = one.renderStart > 0 ? one.renderStart : styleAt;
    frames.add({
      at: origin + one.startTime,
      durationMs: one.duration,
      scriptMs: script,
      styleLayoutMs: Math.max(0, end - styleAt),
      renderMs: Math.max(0, styleAt - renderAt),
      ...(top === undefined
        ? {}
        : {
            topScript: `${top.invoker ?? top.sourceFunctionName ?? "?"} ${String(Math.round(top.duration))}ms`,
          }),
    });
  }
}

if (
  typeof window !== "undefined" &&
  typeof PerformanceObserver !== "undefined"
) {
  start();
  window.__devhubPerf = () => ({
    page: location.pathname.split("/").pop() ?? "",
    interactions: interactions.entries(),
    frames: frames.entries(),
  });
}
