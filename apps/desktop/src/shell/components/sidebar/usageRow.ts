/**
 * What one CLI's rate-limit row in the Sidebar says: which window it shows,
 * what that window reads now, how the row is coloured, and the caption that
 * says why when the colour is not the shown window's own (`docs/agent-gui.md`,
 * "Usage limits in the Sidebar").
 *
 * Of equally long windows the first reported is shown: Claude's account week
 * before its per-model ones, which the decoder reports after it.
 */

import {
  type PlanLimitWindow,
  planLimitWindow,
  usageShareWords,
  usageWindowWords,
  windowAt,
  type UsageWindow,
} from "../../../model/usage";
import { usageLevel, type UsageLevel } from "../../usageLevel";

interface Reading extends PlanLimitWindow {
  /** How much of it is used now: 0 once it has reset. */
  readonly usedPercent: number | undefined;
  /** When it resets, while that is known and still ahead. */
  readonly resetsAt: number | undefined;
  /** Its last reading's reset has passed: it has started again since. */
  readonly stale: boolean;
  readonly level: UsageLevel;
}

/** The shown window's reading, at the strictest window's level. */
export interface UsageRow extends Omit<Reading, "durationMinutes" | "of"> {
  readonly caption: string | undefined;
}

const RANK: Readonly<Record<UsageLevel, number>> = { calm: 0, near: 1, at: 2 };

export function usageRow(
  windows: readonly UsageWindow[],
  now: number,
): UsageRow | undefined {
  const readings = windows.map((one) => asOf(one, now));
  const shown = readings.reduce<Reading | undefined>(
    (shortest, one) =>
      shortest === undefined || minutesOf(one) < minutesOf(shortest)
        ? one
        : shortest,
    undefined,
  );
  if (shown === undefined) return undefined;
  const strictest = readings.reduce((most, one) =>
    RANK[one.level] > RANK[most.level] ? one : most,
  );
  return {
    window: shown.window,
    usedPercent: shown.usedPercent,
    resetsAt: shown.resetsAt,
    stale: shown.stale,
    level: strictest.level,
    caption:
      RANK[strictest.level] > RANK[shown.level]
        ? caption(strictest)
        : undefined,
  };
}

function asOf(one: UsageWindow, now: number): Reading {
  const { reset, usedPercent, resetsAt } = windowAt(one, now);
  return {
    ...planLimitWindow(one),
    usedPercent,
    resetsAt,
    stale: reset,
    level: usageLevel(usedPercent),
  };
}

function minutesOf(one: Reading): number {
  return one.durationMinutes ?? Infinity;
}

function caption(one: Reading): string {
  const { level, usedPercent } = one;
  return `${usageWindowWords(one)} ${usageShareWords(usedPercent)}（${level === "at" ? "上限にほぼ到達" : "上限に接近"}）`;
}
