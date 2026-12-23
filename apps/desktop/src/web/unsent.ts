/**
 * Whether the page holds words the person has not sent, which a page loaded
 * again would not have. What is written to somebody is in the page's book
 * (`draftBook.ts`), and is DevHub's as soon as it was told of it (`keptDrafts`),
 * on its disk before it says so: it comes back into the field. So does a
 * picture, unless DevHub could not keep it (`picturesHere`). What is in any
 * other field, a form's or a dialog's, is the page's alone.
 */

import { draftsHere } from "../shell/draftBook";
import { picturesHere } from "../shell/draftPictures";

/** Each draft as DevHub has it, last given to the page or taken from it, by `draftKey`. */
export const keptDrafts = new Map<string, string>();

/** What takes words, but for the fields whose words are a draft (`data-draft`). */
const OTHER_FIELDS = [
  "textarea",
  "input:not([type])",
  'input[type="text"]',
  'input[type="search"]',
]
  .map((field) => `${field}:not([data-draft])`)
  .join(", ");

export function holdsUnsentWords(page: Document): boolean {
  return (
    picturesHere.size > 0 ||
    draftsHere().some(
      ([key, { words }]) =>
        words.trim() !== "" && words !== (keptDrafts.get(key) ?? ""),
    ) ||
    [
      ...page.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
        OTHER_FIELDS,
      ),
    ].some((field) => field.value.trim() !== "")
  );
}
