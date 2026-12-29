/**
 * How a count of tokens, a size in bytes and a length of time are written:
 * the same figure reads the same wherever it is (`docs/ui-glossary.md`). A
 * moment, and how long ago one was, are `clockTime.ts`'s. An interval the
 * person writes (`90s`, `1h30m`) is not one of these: it is a setting's
 * notation, read back as it is written (`formatInterval`).
 */
import { twoDigits } from "./clockTime.js";

/** `tokenCount`, said as tokens. */
export const tokenWords = (tokens: number): string =>
  `${tokenCount(tokens)} トークン`;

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

/**
 * A size in bytes, in units of 1,024 × 1,024: `12 MB`, `12.3 MB`, and no
 * decimal where it would be zero. Rounded up, so that what is over a limit
 * never reads as the limit (10 MB and a little is `10.1 MB`).
 */
export function megabytes(bytes: number): string {
  return `${String(Math.ceil((bytes / 1024 / 1024) * 10) / 10)} MB`;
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
      ? `${String(minutes)}${unit.minute} ${twoDigits(seconds % 60)}${unit.second}`
      : `${String(minutes)}${unit.minute}`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? two(hours, unit.hour, minutes % 60, unit.minute)
    : two(Math.floor(hours / 24), unit.day, hours % 24, unit.hour);
}

/** How long a run of a program took, to a tenth, for a log line: `3.2 s`. */
export function tookSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * A limit or a period DevHub keeps, exact where `timeLength` drops what is
 * under its last unit: whole minutes as minutes, any other in seconds.
 * `5 分`, `90 秒`; in English `5 min`, `90 s`.
 */
export function limitLength(
  ms: number,
  language: FigureLanguage = "ja",
): string {
  const seconds = Math.round(ms / 100) / 10;
  const [minute, second] =
    language === "ja" ? [UNITS.ja.minute, UNITS.ja.second] : [" min", " s"];
  return seconds >= 60 && seconds % 60 === 0
    ? `${String(seconds / 60)}${minute}`
    : `${String(seconds)}${second}`;
}

/** A count in groups of three digits: `12,345`. */
export function grouped(count: number): string {
  return count.toLocaleString("en-US");
}

/** The size of a text in units of 1,024: `12 KB`. */
export function kilobytes(length: number): string {
  return `${String(Math.round(length / 1024))} KB`;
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

/** A place in a text, both counted from 1: `3 行目、7 列目`. */
export function locationWords(at: {
  readonly line: number;
  readonly column: number;
}): string {
  return `${String(at.line)} 行目、${String(at.column)} 列目`;
}

/** So many of `what`: `未保存のファイル 3 件`. */
export function countedWords(what: string, count: number): string {
  return `${what} ${String(count)} 件`;
}

/** How often in a row something failed: `3 回続けて失敗しました`. */
export function failedInARow(times: number): string {
  return `${String(times)} 回続けて失敗しました`;
}
