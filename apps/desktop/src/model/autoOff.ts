import type { OrchestratorConfig } from "./configTables/orchestrator.js";

/** `HH:MM`'s minute of the day; undefined when it is not one. */
export function clockMinutes(text: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(text.trim());
  return match === null ? undefined : Number(match[1]) * 60 + Number(match[2]);
}

/** The hours it goes off in, as minutes of the day: `[from, until)`, wrapping midnight. */
interface OffHours {
  readonly from: number;
  readonly until: number;
}

function inWindow(minute: number, { from, until }: OffHours): boolean {
  return from <= until
    ? minute >= from && minute < until
    : minute >= from || minute < until;
}

const hourInWindow = (at: Date, hours: OffHours): boolean =>
  inWindow(at.getHours() * 60, hours);

/**
 * The switch due by `now`: the hour on the hour it is in, when that hour and
 * `now` are both in the window (`docs/orchestrator.md`, "Off by itself at
 * night"). 20:30 with from = 20:30 has none yet.
 */
export function autoOffDue(
  config: OrchestratorConfig["auto_off"],
  now: number,
): number | undefined {
  const hours = hoursOf(config);
  if (hours === undefined) return undefined;
  const date = new Date(now);
  if (!inWindow(date.getHours() * 60 + date.getMinutes(), hours))
    return undefined;
  if (!hourInWindow(date, hours)) return undefined;
  date.setMinutes(0, 0, 0);
  return date.getTime();
}

export function nextAutoOffAt(
  config: OrchestratorConfig["auto_off"],
  now: number,
): number | undefined {
  const hours = hoursOf(config);
  if (hours === undefined) return undefined;
  const hour = new Date(now);
  hour.setMinutes(0, 0, 0);
  for (let ahead = 1; ahead <= 25; ahead += 1) {
    const at = new Date(hour.getTime());
    at.setHours(hour.getHours() + ahead);
    if (hourInWindow(at, hours)) return at.getTime();
  }
  return undefined;
}

function hoursOf(config: OrchestratorConfig["auto_off"]): OffHours | undefined {
  const from = clockMinutes(config.from);
  const until = clockMinutes(config.until);
  return !config.enabled || from === undefined || until === undefined
    ? undefined
    : { from, until };
}
