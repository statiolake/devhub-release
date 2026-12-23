/** An interval as a person writes one: `90s`, `5m`, `1h30m`. */

const UNIT_MS = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 24 * 3_600_000,
} as const;

/**
 * `90s`, `5m`, `1h30m`, `2h` as milliseconds; undefined when it is none of
 * those. Bare numbers are refused: a unit is what makes `5` mean something.
 */
export function parseInterval(text: string): number | undefined {
  const trimmed = text.trim();
  if (!/^(\d+(ms|s|m|h|d))+$/u.test(trimmed)) return undefined;
  let total = 0;
  for (const match of trimmed.matchAll(/(\d+)(ms|s|m|h|d)/gu)) {
    const value = Number(match[1]);
    total += value * UNIT_MS[match[2] as keyof typeof UNIT_MS];
  }
  return total;
}

export function intervalProblem(text: string, minimumMs: number): boolean {
  const ms = parseInterval(text);
  return ms === undefined || ms < minimumMs || ms > 7 * 24 * 3_600_000;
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
