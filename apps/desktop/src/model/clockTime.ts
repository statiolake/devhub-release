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
  const date = new Date(epochMs);
  const time = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return Math.abs(epochMs - now) <= CLOCK_HORIZON_MS
    ? time
    : `${date.toLocaleDateString(undefined, { month: "numeric", day: "numeric" })} ${time}`;
}
