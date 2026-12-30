import { timeLength } from "../model/amounts";
import { saidByClock, shortDate, timeOfDay } from "../model/clockTime";

/**
 * When a rate-limit window resets, as every readout of it says so
 * (`saidByClock`). A reset hours away is planned around by the clock, one days
 * away by the day; one already past reads by the same distance, so the one that
 * just went by is still a time.
 */
export function resetTime(epochMs: number, now: number): string {
  return saidByClock(epochMs, now) ? timeOfDay(epochMs) : shortDate(epochMs);
}

/**
 * How long until a rate-limit window resets (`timeLength`), 「あと 2 時間 10 分」. For a reset
 * that is still ahead; one already past is history, and its readout says so
 * instead.
 */
export function resetsIn(epochMs: number, now: number): string {
  const left = epochMs - now;
  return left < 60_000 ? "あと 1 分未満" : `あと ${timeLength(left)}`;
}
