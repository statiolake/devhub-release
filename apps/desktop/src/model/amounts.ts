/**
 * How a count of tokens, a size in bytes and a length of time are written:
 * the same figure reads the same wherever it is (`docs/ui-glossary.md`). A
 * moment, and how long ago one was, are `clockTime.ts`'s. An interval the
 * person writes (`90s`, `1h30m`) is not one of these: it is a setting's
 * notation, read back as it is written (`formatInterval`).
 */
export function twoDigits(n: number): string {
  return String(n).padStart(2, "0");
}

export const tokenWords = (tokens: number): string =>
  `${tokenCount(tokens)} トークン`;

/** A count on a mark (a bell, a tab): none under one, and `99+` over 99. */
export function countOnMark(count: number): string | undefined {
  if (!(count >= 1)) return undefined;
  return count > 99 ? "99+" : String(Math.trunc(count));
}

/** One decimal, and none where it would be zero (`200k`). */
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
 * Rounded up, so that what is over a limit never reads as the limit (10 MB and
 * a little is `10.1 MB`).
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

export type TimeUnit = keyof (typeof UNITS)[FigureLanguage];

export const timeCount = (
  count: number,
  unit: TimeUnit,
  language: FigureLanguage = "ja",
): string => `${String(count)}${UNITS[language][unit]}`;

/**
 * A length of time in its largest two units (`docs/ui-glossary.md`). A length
 * being watched as it grows (`running`) keeps its seconds within the hour, in
 * two digits, so it does not jump. What is under the last unit is dropped; less
 * than nothing (another machine's clock ahead of this one) is `0 秒`.
 */
export function timeLength(
  ms: number,
  {
    running = false,
    language = "ja",
  }: { readonly running?: boolean; readonly language?: FigureLanguage } = {},
): string {
  const said = (count: number, unit: TimeUnit) =>
    timeCount(count, unit, language);
  const two = (large: number, of: TimeUnit, small: number, unit: TimeUnit) =>
    small === 0 ? said(large, of) : `${said(large, of)} ${said(small, unit)}`;
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return said(seconds, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return running
      ? `${said(minutes, "minute")} ${twoDigits(seconds % 60)}${UNITS[language].second}`
      : said(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? two(hours, "hour", minutes % 60, "minute")
    : two(Math.floor(hours / 24), "day", hours % 24, "hour");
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

export function grouped(count: number): string {
  return count.toLocaleString("en-US");
}

export function kilobytes(length: number): string {
  return `${String(Math.round(length / 1024))} KB`;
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

/** A place in a text, its line and its column counted from 1. */
export interface SourceLocation {
  readonly line: number;
  readonly column: number;
}

export function locationWords(at: SourceLocation): string {
  return `${String(at.line)} 行目、${String(at.column)} 列目`;
}

export function countedWords(what: string, count: number): string {
  return `${what} ${String(count)} 件`;
}

export function failedInARow(times: number): string {
  return `${String(times)} 回続けて失敗しました`;
}
