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

/** A key or a value as a sentence about it names it: enough of it to be known by. */
export function named(text: string): string {
  return cutTo(text, 60);
}

/** The end of `text` in at most `most` characters, where the end is what says it: a `…` stands for what was before. */
export function endTo(text: string, most: number): string {
  if (text.length <= most) return text;
  return `…${text.slice(1 - most)}`;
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

/** The first `most` of `lines`, and how many more there are, counted as `counted`. */
export function fewOf(
  lines: readonly string[],
  most: number,
  counted = "件",
): readonly string[] {
  return lines.length <= most
    ? lines
    : [
        ...lines.slice(0, most),
        `ほか ${String(lines.length - most)} ${counted}`,
      ];
}

/** A sentence without its full stop: one said inside another. */
export function withoutStop(sentence: string): string {
  return sentence.replace(/[。.]$/u, "");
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
