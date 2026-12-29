/**
 * Where dictated words meet other words, and whether a space goes between.
 *
 * Two places join text that was spoken: main, joining the segments Whisper
 * cut a recording into (`main/voice/whisper.ts`), and the composer, putting a
 * transcript in among what was already typed (`shell/conversation/dictation.ts`).
 * Both follow one rule, so it is written once: Latin text meets with a space,
 * and wherever either side is Japanese (or Chinese) it meets with none,
 * because those scripts have no spaces to put back. Text that already has
 * whitespace at the seam needs no more.
 */

import { isJapanese } from "./japaneseText.js";

/** Whether `before` (a character) and `after` (a character) meet with a space. */
export function needsSpace(before: string, after: string): boolean {
  if (before === "" || after === "") return false;
  return (
    !isJapanese(before) && !isJapanese(after) && !/\s/u.test(before + after)
  );
}

/** `text` and `more` as one, with a space only where `needsSpace` says so. */
export function joinSpoken(text: string, more: string): string {
  if (more === "") return text;
  if (text === "") return more;
  return needsSpace(text.at(-1)!, more[0]!)
    ? `${text} ${more}`
    : `${text}${more}`;
}
