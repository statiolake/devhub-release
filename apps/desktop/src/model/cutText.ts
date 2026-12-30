/** Counted by code point, so a cut never leaves half of one. */
export function cutTo(text: string, most: number): string {
  if (text.length <= most) return text;
  // No more of a long text than the count needs: a code point is two units at most.
  const chars = [...text.slice(0, 2 * most + 2)];
  return chars.length <= most ? text : `${chars.slice(0, most - 1).join("")}…`;
}

/** How much of what another wrote a refusal quotes: its start, enough to know it by. */
export const QUOTED_CHARS = 200;

/** How much of some words names what they are about, where a line or a label names it by them. */
export const NAME_CHARS = 40;

export function named(text: string): string {
  return cutTo(text, 60);
}

export function endTo(text: string, most: number): string {
  if (text.length <= most) return text;
  return `…${tailOf(text, most - 1)}`;
}

/**
 * In units, for a bound on its size alone: nothing says it was cut, and it
 * never ends in half a character.
 */
export function headOf(text: string, most: number): string {
  return text.length <= most
    ? text
    : text.slice(0, most).replace(/[\ud800-\udbff]$/u, "");
}

export function tailOf(text: string, most: number): string {
  return text.length <= most
    ? text
    : text.slice(text.length - most).replace(/^[\udc00-\udfff]/u, "");
}

export function onOneLine(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function lineTo(text: string, most: number): string {
  return cutTo(onOneLine(text), most);
}

export function firstSaid(text: string): string {
  return saidLines(text)[0] ?? "";
}

export function linesJoined(text: string): string {
  return saidLines(text).join(" / ");
}

/** `ほか 3 件`. */
export function othersWords(count: number, counted = "件"): string {
  return `ほか ${String(count)} ${counted}`;
}

export function fewOf(
  lines: readonly string[],
  most: number,
  counted = "件",
): readonly string[] {
  return lines.length <= most
    ? lines
    : [...lines.slice(0, most), othersWords(lines.length - most, counted)];
}

/** For one said inside another. */
export function withoutStop(sentence: string): string {
  return sentence.replace(STOP, "");
}

export function hasStop(text: string): boolean {
  return STOP.test(text);
}

const STOP = /[。.]$/u;

/**
 * A name typed in a sentence (`@handle`, `/skill`) as the word it stands in,
 * without the punctuation after it, a quote's or a bracket's end among it.
 */
export function withoutPunctuation(word: string): string {
  return word.replace(/[.,:;!?)\]}"'`、。，．：；！？）」』]+$/u, "");
}

export function saidLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

export function listed(names: readonly string[]): string {
  return names.join(", ") || "なし";
}

export function firstOf(names: readonly string[]): string {
  return `${names.slice(0, 3).join(", ")}${names.length > 3 ? ", …" : ""}`;
}
