/**
 * Where dictated words meet other words, and whether a space goes between:
 * Whisper's segments (`main/voice/whisper.ts`), and a transcript put in among
 * what was already typed (`shell/conversation/dictation.ts`). Latin text meets
 * with a space, and wherever either side is Japanese (or Chinese) it meets with
 * none, because those scripts have no spaces to put back.
 */

import { isJapanese } from "./japaneseText.js";

/** `before` and `after`: a character each. */
export function needsSpace(before: string, after: string): boolean {
  if (before === "" || after === "") return false;
  return (
    !isJapanese(before) && !isJapanese(after) && !/\s/u.test(before + after)
  );
}

export function joinSpoken(text: string, more: string): string {
  if (more === "") return text;
  if (text === "") return more;
  return needsSpace(text.at(-1)!, more[0]!)
    ? `${text} ${more}`
    : `${text}${more}`;
}
