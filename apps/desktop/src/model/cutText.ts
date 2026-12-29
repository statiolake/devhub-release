/**
 * `text` in at most `most` characters: one longer is cut, and a `…` says so.
 * Counted by code point, so a cut never leaves half of one.
 */
export function cutTo(text: string, most: number): string {
  if (text.length <= most) return text;
  // No more of a long text than the count needs: a code point is two units at most.
  const chars = [...text.slice(0, 2 * most + 2)];
  return chars.length <= most ? text : `${chars.slice(0, most - 1).join("")}…`;
}

/** How much of some words names what they are about, where a line or a label names it by them. */
export const NAME_CHARS = 40;

/** A key or a value as a sentence about it names it: enough of it to be known by. */
export function named(text: string): string {
  return cutTo(text, 60);
}

/** The end of `text` in at most `most` characters, where the end is what says it: a `…` stands for what was before. */
export function endTo(text: string, most: number): string {
  if (text.length <= most) return text;
  return `…${tailOf(text, most - 1)}`;
}

/** The first `most` units of `text`, for a bound on its size alone: nothing says it was cut, and it never ends in half a character. */
export function headOf(text: string, most: number): string {
  return text.length <= most
    ? text
    : text.slice(0, most).replace(/[\ud800-\udbff]$/u, "");
}

/** The last `most` units of `text`, as `headOf` its first: it never begins with half a character. */
export function tailOf(text: string, most: number): string {
  return text.length <= most
    ? text
    : text.slice(text.length - most).replace(/^[\udc00-\udfff]/u, "");
}

/** `text` on one line: each run of white space one space, none at its ends. */
export function onOneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** `text` on one line (`onOneLine`), in at most `most` characters. */
export function lineTo(text: string, most: number): string {
  return cutTo(onOneLine(text), most);
}

/** `text`'s first line that says something; empty when none does. */
export function firstSaid(text: string): string {
  return saidLines(text)[0] ?? "";
}

/** `text` on one line, its lines told apart by ` / `. */
export function linesJoined(text: string): string {
  return saidLines(text).join(" / ");
}

/** How many more there are than were named: `ほか 3 件`. */
export function othersWords(count: number, counted = "件"): string {
  return `ほか ${String(count)} ${counted}`;
}

/** The first `most` of `lines`, and how many more there are, counted as `counted`. */
export function fewOf(
  lines: readonly string[],
  most: number,
  counted = "件",
): readonly string[] {
  return lines.length <= most
    ? lines
    : [...lines.slice(0, most), othersWords(lines.length - most, counted)];
}

/** A sentence without its full stop: one said inside another. */
export function withoutStop(sentence: string): string {
  return sentence.replace(STOP, "");
}

/** Whether `text` is said as a whole sentence, its stop with it. */
export function hasStop(text: string): boolean {
  return STOP.test(text);
}

/** The stop a sentence ends in, Japanese or English. */
const STOP = /[。.]$/u;

/**
 * A name typed in a sentence (`@handle`, `/skill`) as the word it stands in,
 * without the punctuation after it, a quote's or a bracket's end among it.
 */
export function withoutPunctuation(word: string): string {
  return word.replace(/[.,:;!?)\]}"'`、。，．：；！？）」』]+$/u, "");
}

/** The lines of `text` that say something, each without the space around it. */
export function saidLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** `names` in a sentence; 「なし」 where there is none. */
export function listed(names: readonly string[]): string {
  return names.join(", ") || "なし";
}

/** The first names of a list, said short. */
export function firstOf(names: readonly string[]): string {
  return `${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""}`;
}
