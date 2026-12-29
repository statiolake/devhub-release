/** The hours the Orchestrator goes off in (`[orchestrator.auto_off]`). */

import type { OrchestratorConfig } from "./configTables/orchestrator.js";

/** `HH:MM`'s minute of the day; undefined when it is not one. */
export function clockMinutes(text: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(text.trim());
  return match === null ? undefined : Number(match[1]) * 60 + Number(match[2]);
}

/** Whether the local minute of the day `minute` is in `[from, until)`, wrapping midnight. */
function inWindow(minute: number, from: number, until: number): boolean {
  return from <= until
    ? minute >= from && minute < until
    : minute >= from || minute < until;
}

/** Whether the hour `at` is in begins in the window. */
const hourInWindow = (at: Date, from: number, until: number): boolean =>
  inWindow(at.getHours() * 60, from, until);

/**
 * The switch due by `now`: the hour on the hour it is in, when that hour
 * and `now` are both in the window — the switch to make now if it was not
 * made (on time, late, or at a wake inside the window after a missed hour).
 * Undefined outside the window, before its first hour (20:30 with from =
 * 20:30), disabled or malformed.
 */
export function autoOffDue(
  config: OrchestratorConfig["auto_off"],
  now: number,
): number | undefined {
  const hours = hoursOf(config);
  if (hours === undefined) return undefined;
  const { from, until } = hours;
  const date = new Date(now);
  if (!inWindow(date.getHours() * 60 + date.getMinutes(), from, until))
    return undefined;
  if (!hourInWindow(date, from, until)) return undefined;
  date.setMinutes(0, 0, 0);
  return date.getTime();
}

/** The next hour on the hour after `now` that is in the window. */
export function nextAutoOffAt(
  config: OrchestratorConfig["auto_off"],
  now: number,
): number | undefined {
  const hours = hoursOf(config);
  if (hours === undefined) return undefined;
  const { from, until } = hours;
  const hour = new Date(now);
  hour.setMinutes(0, 0, 0);
  for (let ahead = 1; ahead <= 25; ahead += 1) {
    const at = new Date(hour.getTime());
    at.setHours(hour.getHours() + ahead);
    if (hourInWindow(at, from, until)) return at.getTime();
  }
  return undefined;
}

/** The minutes of the day it is off from and until; none when it is not on, or a time does not read. */
function hoursOf(
  config: OrchestratorConfig["auto_off"],
): { readonly from: number; readonly until: number } | undefined {
  const from = clockMinutes(config.from);
  const until = clockMinutes(config.until);
  return !config.enabled || from === undefined || until === undefined
    ? undefined
    : { from, until };
}
