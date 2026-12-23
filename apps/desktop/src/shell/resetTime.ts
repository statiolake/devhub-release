import { timeLength } from "../model/amounts";
import { saidByClock, shortDate, timeOfDay } from "../model/clockTime";

/**
 * When a rate-limit window resets, as every readout of it says so: the time,
 * `16:50`, when the reset is near enough for it (`saidByClock`), even past
 * midnight; the date alone, `10/3`, when it is further off. A
 * reset hours away is planned around by the clock, one days away by the day,
 * and a weekly or monthly window reads the same way as a five-hour one does
 * once it is that close. A reset already past reads by the same distance, so
 * the one that just went by is still a time. The Sidebar's usage row and its
 * tooltip both use this, so one reset never reads two ways.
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
