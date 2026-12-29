import type { FigureLanguage } from "./amounts.js";
import { HOUR_MS } from "./clock.js";

/** How near a moment is still said by the clock alone, without its date. */
const CLOCK_HORIZON_MS = 12 * HOUR_MS;

/**
 * When something happened or will happen, as a line of text says it to the
 * person (*resuming at 16:50*, a report's 「16:50 に伝えた」): on the reader's
 * own clock, 24-hour — the time alone within twelve hours of now, the short
 * date and the time further off, `10/3 16:50`. Never UTC, never ISO: those
 * are for the journal.
 */
export function clockTime(epochMs: number, now: number): string {
  return saidByClock(epochMs, now) ? timeOfDay(epochMs) : dateTime(epochMs);
}

/** Whether a moment is near enough `now` that the time alone says which it is. */
export function saidByClock(epochMs: number, now: number): boolean {
  return Math.abs(epochMs - now) <= CLOCK_HORIZON_MS;
}

/** `n` as a clock and a date write it: `05`. */
export function twoDigits(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * The time alone, `05:18`, on the reader's own clock; with its seconds,
 * `05:18:09`, where moments a few seconds apart are told from each other, and
 * its milliseconds, `05:18:09.042`, where a program's steps are.
 */
export function timeOfDay(
  epochMs: number,
  to?: "seconds" | "milliseconds",
): string {
  const at = new Date(epochMs);
  const time = [
    at.getHours(),
    at.getMinutes(),
    ...(to === undefined ? [] : [at.getSeconds()]),
  ]
    .map(twoDigits)
    .join(":");
  return to === "milliseconds"
    ? `${time}.${String(at.getMilliseconds()).padStart(3, "0")}`
    : time;
}

/** The date alone, `10/3`. */
export function shortDate(epochMs: number): string {
  const at = new Date(epochMs);
  return `${String(at.getMonth() + 1)}/${String(at.getDate())}`;
}

/**
 * The same moment always with its date, `10/3 16:50`: for words that are
 * written once and read days later (a trouble's text), and a moment awaited.
 */
export function dateTime(epochMs: number): string {
  return `${shortDate(epochMs)} ${timeOfDay(epochMs)}`;
}

/**
 * A moment of any year, for a record of when something was decided or last
 * done: `2026/11/30 18:00`, in the UI's language whatever the system's is.
 */
export function recordedTime(at: string | number): string {
  return new Date(at).toLocaleString("ja-JP", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** The moment a text another program wrote says, as ms since the epoch; undefined: it says none. */
export function momentIn(written: unknown): number | undefined {
  const at = typeof written === "string" ? Date.parse(written) : Number.NaN;
  return Number.isNaN(at) ? undefined : at;
}

/** The whole of an ISO date, or date and time: `Date.parse` passes over words after one. */
const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)? ?(?:Z|UTC|GMT|[+-]\d{2}:?\d{2})?)?$/iu;

/**
 * The moment typed as an ISO date and time, as ms since the epoch: local
 * unless it says otherwise, and a date alone its local midnight, as a person
 * means it (`Date.parse` reads it as UTC's). Undefined: it is not one.
 */
export function typedMoment(text: string): number | undefined {
  const typed = text.trim();
  if (!ISO_TIME.test(typed)) return undefined;
  return momentIn(/^[\d-]+$/u.test(typed) ? `${typed}T00:00` : typed);
}

/** A moment in a file's name: sortable, with no colon or point. */
export function fileTime(at: Date): string {
  return at.toISOString().replace(/[:.]/gu, "-");
}

/** When a limit starts again: `18:00 にリセット`. */
export const resetsWords = (at: string | number, now: number): string =>
  `${clockTime(typeof at === "string" ? Date.parse(at) : at, now)} にリセット`;

/** Under a minute ago. */
export const JUST_NOW = "たった今";

/**
 * How long ago, in words: 「たった今」「5 分前」「昨日」「3 週間前」; in an English
 * line for an Agent, `just now`, `5m ago`, `yesterday`, `3w ago`.
 */
export function agoWords(ms: number, language: FigureLanguage = "ja"): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const ja = language === "ja";
  if (minutes < 1) return ja ? JUST_NOW : "just now";
  if (minutes < 60) return ja ? `${minutes} 分前` : `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return ja ? `${hours} 時間前` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return ja ? "昨日" : "yesterday";
  if (days < 7) return ja ? `${days} 日前` : `${days}d ago`;
  const [length, unit, short] =
    days < 30
      ? ([7, "週間", "w"] as const)
      : days < 365
        ? ([30, "か月", "mo"] as const)
        : ([365, "年", "y"] as const);
  const many = Math.floor(days / length);
  return ja ? `${many} ${unit}前` : `${many}${short} ago`;
}

/** The first of `times`; undefined when there is none. */
export function earliest(times: readonly number[]): number | undefined {
  return times.length === 0 ? undefined : Math.min(...times);
}

/** The first of `times` still to come at `now`; undefined: none is. */
export function nextAfter(
  now: number,
  times: readonly number[],
): number | undefined {
  return earliest(times.filter((at) => at > now));
}
