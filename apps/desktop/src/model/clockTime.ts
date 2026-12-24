import type { FigureLanguage } from "./amounts.js";

/** How near a moment is still said by the clock alone, without its date. */
const CLOCK_HORIZON_MS = 12 * 60 * 60_000;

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

/**
 * The time alone, `05:18`, on the reader's own clock; with its seconds,
 * `05:18:09`, where moments a few seconds apart are told from each other.
 */
export function timeOfDay(epochMs: number, to?: "seconds"): string {
  const at = new Date(epochMs);
  const two = (n: number) => String(n).padStart(2, "0");
  return [
    at.getHours(),
    at.getMinutes(),
    ...(to === undefined ? [] : [at.getSeconds()]),
  ]
    .map(two)
    .join(":");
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

/**
 * How long ago, in words: 「たった今」「5 分前」「昨日」「3 週間前」; in an English
 * line for an Agent, `just now`, `5m ago`, `yesterday`, `3w ago`.
 */
export function agoWords(ms: number, language: FigureLanguage = "ja"): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const ja = language === "ja";
  if (minutes < 1) return ja ? "たった今" : "just now";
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
