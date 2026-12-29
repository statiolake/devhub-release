/** An interval as a person writes one: `90s`, `5m`, `1h30m`, `1.5h`. */

import { DAY_MS, HOUR_MS, MINUTE_MS } from "./clock.js";
import { InvariantViolation } from "./invariant.js";

/** How long each unit is, by the letters it is written with. */
export const UNIT_MS = {
  ms: 1,
  s: 1000,
  m: MINUTE_MS,
  h: HOUR_MS,
  d: DAY_MS,
} as const;

/** One part of an interval: a number and its unit. */
const PART = `(\\d+(?:\\.\\d+)?)(${Object.keys(UNIT_MS).join("|")})`;
const WHOLE = new RegExp(`^(?:${PART})+$`, "u");
const PARTS = new RegExp(PART, "gu");

/**
 * `90s`, `5m`, `1h30m`, `1.5h` as whole milliseconds; undefined when it is none of
 * those. Bare numbers are refused: a unit is what makes `5` mean something.
 */
export function parseInterval(text: string): number | undefined {
  const trimmed = text.trim();
  if (!WHOLE.test(trimmed)) return undefined;
  let total = 0;
  for (const match of trimmed.matchAll(PARTS)) {
    const value = Number(match[1]);
    total += value * UNIT_MS[match[2] as keyof typeof UNIT_MS];
  }
  return Math.round(total);
}

/** The milliseconds of an interval the settings hold: their declaration refused any other text. */
export function settledInterval(text: string): number {
  const ms = parseInterval(text);
  if (ms === undefined)
    throw new InvariantViolation(`The settings hold no interval: ${text}`);
  return ms;
}

/** The longest an interval of the settings may be. */
export const LONGEST_INTERVAL_MS = 7 * DAY_MS;

export function intervalProblem(text: string, minimumMs: number): boolean {
  const ms = parseInterval(text);
  return ms === undefined || ms < minimumMs || ms > LONGEST_INTERVAL_MS;
}

/** `90s`, `5m`, `1h30m`: an interval as a person writes one. */
export function formatInterval(ms: number): string {
  if (ms % 1000 !== 0) return `${String(ms)}ms`;
  let seconds = ms / 1000;
  const hours = Math.floor(seconds / 3600);
  seconds -= hours * 3600;
  const minutes = Math.floor(seconds / 60);
  seconds -= minutes * 60;
  return (
    [
      hours > 0 ? `${String(hours)}h` : "",
      minutes > 0 ? `${String(minutes)}m` : "",
      seconds > 0 ? `${String(seconds)}s` : "",
    ].join("") || "0s"
  );
}
