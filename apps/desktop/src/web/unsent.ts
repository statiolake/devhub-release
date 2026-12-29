/**
 * Whether the page holds words the person has not sent, which a page loaded
 * again would not have. What is written to somebody is in the page's book
 * (`draftBook.ts`), and is DevHub's as soon as it was told of it (`keptDrafts`),
 * on its disk before it says so: it comes back into the field. So does a
 * picture, unless DevHub could not keep it (`picturesHere`). What is in any
 * other field, a form's or a dialog's, is the page's alone.
 */

import { draftsHere, writtenKey } from "../shell/draftBook";
import { picturesHere } from "../shell/draftPictures";
import { holdsItsOwnWords } from "../shell/typesText";

/** Each draft as DevHub has it, last given to the page or taken from it, by `draftKey`. */
export const keptDrafts = new Map<string, string>();

export function holdsUnsentWords(page: Document): boolean {
  return (
    picturesHere.size > 0 ||
    draftsHere().some(
      ({ at, words }) =>
        words.trim() !== "" && words !== (keptDrafts.get(writtenKey(at)) ?? ""),
    ) ||
    [...page.querySelectorAll("textarea, input")].some(holdsItsOwnWords)
  );
}
