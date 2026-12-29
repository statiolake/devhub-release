/** What a text somebody writes is refused for, whatever it is a text of. */

import { hasControlCharacter } from "./controlCharacters.js";

/** How long a text is to whoever wrote it: its characters, one outside the basic plane one of them. */
export function textLength(text: string): number {
  return [...text].length;
}

/** `what` is over the most characters it may have. */
export function tooLongWords(what: string, limit: number): string {
  return `${what}は ${String(limit)} 文字までにしてください。`;
}

/** Why `text`, a `what`, is no single line of at most `limit` characters; undefined when it is one. */
export function lineProblem(
  what: string,
  text: string,
  limit: number,
): string | undefined {
  if (textLength(text) > limit) return tooLongWords(what, limit);
  // A control character is a line break, a tab or one nobody sees.
  if (hasControlCharacter(text))
    return `${what}は制御文字のない 1 行にしてください。`;
  return undefined;
}
