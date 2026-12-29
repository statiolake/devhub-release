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

/** Whose words are in the book: a draft of main's, or a field, by its name. */
export type WrittenIn =
  | DraftFor
  | { readonly kind: "field"; readonly name: string };

/** What it is kept by: two are the same when theirs are. */
export function writtenKey(at: WrittenIn): string {
  return at.kind === "field" ? at.name : draftKey(at);
}

const NOTHING: Unsent = { words: "", pictures: [] };

/**
 * By `writtenKey`; words typed before main said what their draft has are their
 * field's (`Drafts.begin`), until they are part of it.
 */
const book = new Map<string, Written>();

/** What is written, and where. */
interface Written extends Unsent {
  readonly at: WrittenIn;
}

function write(at: WrittenIn, change: Partial<Unsent>): void {
  const key = writtenKey(at);
  const now = { ...(book.get(key) ?? NOTHING), ...change, at };
  if (now.words === "" && now.pictures.length === 0) book.delete(key);
  else book.set(key, now);
}

/** What is written `at` there is `words` on this page; "": none. */
export function wordsWritten(at: WrittenIn, words: string): void {
  write(at, { words });
}

/** The pictures attached to it here are these now. */
export function picturesAttached(
  of: DraftFor,
  pictures: readonly DraftPicture[],
): void {
  write(of, { pictures });
}

/** The draft as this page has it. */
export function draftHere(of: DraftFor): Unsent {
  return book.get(draftKey(of)) ?? NOTHING;
}

/** Every draft here, those last begun last. */
export function draftsHere(): readonly Written[] {
  return [...book.values()];
}

/** What the draft was for is gone, or it was sent: the page has nothing of it. */
export function forgetDraft(of: DraftFor): void {
  book.delete(draftKey(of));
}

/** For tests: as a fresh page has it. */
export function forgetDrafts(): void {
  book.clear();
}
