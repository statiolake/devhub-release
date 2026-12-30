/**
 * Whether the page holds words the person has not sent, which a page loaded
 * again would not have. A picture is one only when DevHub could not keep it
 * (`picturesHere`).
 */

import { draftsHere, writtenKey } from "../shell/draftBook";
import { picturesHere } from "../shell/draftPictures";
import { holdsItsOwnWords } from "../shell/typesText";

/** Each draft as DevHub has it, by `draftKey`. */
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
