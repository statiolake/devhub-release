/**
 * What the person has written on this page and not sent, by draft: the words
 * as their field has them, or had them as it went, and the pictures attached to
 * them (`docs/drafts.md`). The page's one copy; the drafts are main's, which is
 * told every change (`useDraftReport`, the only writer of a field's words).
 *
 * It is written as the person types, before main is told. So a field drawn
 * again at once has its words, though the last report of them is still on its
 * way; and whether the page holds words main does not is one question, asked of
 * this book (`web/unsent.ts`).
 */

import {
  draftKey,
  type DraftFor,
  type DraftPicture,
  type Unsent,
} from "../model/draft";

const NOTHING: Unsent = { words: "", pictures: [] };

/**
 * By `draftKey`; words typed before main said what their draft has, by their
 * field's name (`Drafts.begin`), until they are part of it.
 */
const book = new Map<string, Unsent>();

function write(key: string, change: Partial<Unsent>): void {
  const now = { ...(book.get(key) ?? NOTHING), ...change };
  if (now.words === "" && now.pictures.length === 0) book.delete(key);
  else book.set(key, now);
}

/** The draft under `key` is `words` on this page; "": none. */
export function wordsWritten(key: string, words: string): void {
  write(key, { words });
}

/** The pictures attached to it here are these now. */
export function picturesAttached(
  of: DraftFor,
  pictures: readonly DraftPicture[],
): void {
  write(draftKey(of), { pictures });
}

/** The draft as this page has it. */
export function draftHere(of: DraftFor): Unsent {
  return book.get(draftKey(of)) ?? NOTHING;
}

/** Every draft here, those last begun last. */
export function draftsHere(): readonly (readonly [key: string, Unsent])[] {
  return [...book];
}

/** What the draft was for is gone, or it was sent: the page has nothing of it. */
export function forgetDraft(of: DraftFor): void {
  book.delete(draftKey(of));
}

/** For tests: as a fresh page has it. */
export function forgetDrafts(): void {
  book.clear();
}
