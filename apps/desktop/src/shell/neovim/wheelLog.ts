/**
 * A record of the wheel's events and what pixel scrolling made of them,
 * for a report from a machine no test runs on (a Mac's trackpad, a mouse
 * with its own momentum). Off unless asked for in DevHub's Developer
 * Tools console:
 *
 *     localStorage.setItem("devhub.wheelLog", "1")
 *
 * then scroll, and copy it out with `copy(JSON.stringify(__devhubWheelLog))`
 * (`localStorage.removeItem("devhub.wheelLog")` turns it off). Each entry:
 * the event's own time and the page's when it was taken (ms), its deltas
 * and deltaMode, and the window's display after it (`off`, `want`, the
 * landing under way and whether it is a momentum's, landed, open).
 */

const KEY = "devhub.wheelLog";
const MOST = 5000;
let checked = -Infinity;
let on = false;

function enabled(now: number): boolean {
  if (now - checked < 1000) return on;
  checked = now;
  try {
    on = globalThis.localStorage?.getItem(KEY) === "1";
  } catch {
    on = false;
  }
  return on;
}

export function wheelLog(entry: Record<string, unknown>): void {
  const now = performance.now();
  if (!enabled(now)) return;
  const g = globalThis as { __devhubWheelLog?: unknown[] };
  const log = (g.__devhubWheelLog ??= []);
  log.push({ at: Math.round(now * 10) / 10, ...entry });
  if (log.length > MOST) log.splice(0, log.length - MOST);
}
