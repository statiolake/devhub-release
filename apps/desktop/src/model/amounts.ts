/**
 * How a count of tokens, a size in bytes and a length of time are written:
 * the same figure reads the same wherever it is (`docs/ui-glossary.md`). A
 * moment, and how long ago one was, are `clockTime.ts`'s. An interval the
 * person writes (`90s`, `1h30m`) is not one of these: it is a setting's
 * notation, read back as it is written (`formatInterval`, `everyWords`).
 */

/**
 * A count of tokens: `850`, `12.3k`, `1.5M`, `2.1B`. One decimal, and none
 * where it would be zero (`200k`).
 */
export function tokenCount(tokens: number): string {
  const whole = Math.round(tokens);
  if (Math.abs(whole) < 1_000) return String(whole);
  for (const [unit, size] of [
    ["k", 1_000],
    ["M", 1_000_000],
  ] as const) {
    const figure = Math.round((tokens / size) * 10) / 10;
    if (Math.abs(figure) < 1_000) return `${String(figure)}${unit}`;
  }
  return `${String(Math.round(tokens / 100_000_000) / 10)}B`;
}

/** A size in bytes, in units of 1,024 × 1,024: `12 MB`, `12.3 MB`, and no decimal where it would be zero. */
export function megabytes(bytes: number): string {
  return `${String(Math.round((bytes / 1024 / 1024) * 10) / 10)} MB`;
}

/** The language a figure's units are in: the person's, or an English line's for an Agent. */
export type FigureLanguage = "ja" | "en";

const UNITS = {
  ja: { second: " 秒", minute: " 分", hour: " 時間", day: " 日" },
  en: { second: "s", minute: "m", hour: "h", day: "d" },
} as const satisfies Record<FigureLanguage, Record<string, string>>;

/**
 * A length of time in its largest two units: `45 秒`, `12 分`, `3 時間 5 分`,
 * `2 日 4 時間`; in English `45s`, `12m`, `3h 5m`, `2d 4h`. A length being
 * watched as it grows (`running`) keeps its seconds within the hour,
 * `2 分 05 秒`: two digits, so it does not jump. What is under the last unit
 * is dropped; less than nothing (another machine's clock ahead of this one)
 * is `0 秒`.
 */
export function timeLength(
  ms: number,
  {
    running = false,
    language = "ja",
  }: { readonly running?: boolean; readonly language?: FigureLanguage } = {},
): string {
  const unit = UNITS[language];
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${String(seconds)}${unit.second}`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return running
      ? `${String(minutes)}${unit.minute} ${String(seconds % 60).padStart(2, "0")}${unit.second}`
      : `${String(minutes)}${unit.minute}`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? two(hours, unit.hour, minutes % 60, unit.minute)
    : two(Math.floor(hours / 24), unit.day, hours % 24, unit.hour);
}

function two(large: number, of: string, small: number, unit: string): string {
  return small === 0
    ? `${String(large)}${of}`
    : `${String(large)}${of} ${String(small)}${unit}`;
}

/**
 * Bytes as the Task Manager writes them: MB below a gigabyte, GB from there,
 * with a fixed number of decimals so a column of them lines up.
 */
export function formatBytes(bytes: number): string {
  const mb = bytes / 1024 ** 2;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  return `${(mb / 1024).toFixed(mb < 10 * 1024 ? 2 : 1)} GB`;
}
