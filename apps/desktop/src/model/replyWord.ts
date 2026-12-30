/**
 * The word a model's reply opens with, where it was asked for a word (a
 * verdict, a number): the emphasis, code marks and quotes round it, and the
 * colon or stop after it, are the model's manner and not its answer.
 */
export interface Opening {
  /** As written: letters (`NOT_YET`), or a number. */
  readonly word: string;
  readonly colon: boolean;
  /** Trimmed; "" when it is all there is. */
  readonly rest: string;
}

const OPENING =
  /^([\s*_`"'「『]*)([A-Za-z]+(?:_[A-Za-z]+)*|\d+)([*_`"'」』]*)\s*([:：。.]?)[*_`"'」』]*\s*([\s\S]*)$/u;

/** Undefined when it opens with something else. */
export function openingOf(reply: string): Opening | undefined {
  const [, before = "", word, after = "", mark, rest = ""] =
    OPENING.exec(reply) ?? [];
  if (word === undefined) return undefined;
  // Marks opened before the word and not closed after it close at the end.
  const round = before.trim() !== "" && after === "";
  return {
    word,
    colon: mark === ":" || mark === "：",
    rest: (round ? rest.replace(/[\s*_`"'」』]+$/u, "") : rest).trim(),
  };
}

/** In whatever case: a model asked for `NOT_YET` may write `not_yet`. */
export function wordAmong<T extends string>(
  words: readonly T[],
  said: string | undefined,
): T | undefined {
  const word = said?.toLowerCase();
  return words.find((one) => one.toLowerCase() === word);
}

export function onlyWordOf(reply: string): string | undefined {
  const opening = openingOf(reply);
  return opening?.rest === "" ? opening.word : undefined;
}
