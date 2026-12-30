/**
 * What the person has written on this page and not sent, by draft
 * (`docs/drafts.md`, "How it is told"). `useDraftReport` is the only writer of
 * a field's words.
 */

import {
  draftKey,
  type DraftFor,
  type DraftPicture,
  type Unsent,
} from "../model/draft";

export type WrittenIn =
  | DraftFor
  | { readonly kind: "field"; readonly name: string };

export function writtenKey(at: WrittenIn): string {
  return at.kind === "field" ? at.name : draftKey(at);
}

const NOTHING: Unsent = { words: "", pictures: [] };

/**
 * By `writtenKey`; words typed before main said what their draft has are their
 * field's (`Drafts.begin`), until they are part of it.
 */
const book = new Map<string, Written>();

interface Written extends Unsent {
  readonly at: WrittenIn;
}

/** A field holding blanks alone is written in: here what is typed is kept as typed, where main keeps no draft that `saysNothing`. */
function write(at: WrittenIn, change: Partial<Unsent>): void {
  const key = writtenKey(at);
  const now = { ...(book.get(key) ?? NOTHING), ...change, at };
  if (now.words === "" && now.pictures.length === 0) book.delete(key);
  else book.set(key, now);
}

export function wordsWritten(at: WrittenIn, words: string): void {
  write(at, { words });
}

export function picturesAttached(
  of: DraftFor,
  pictures: readonly DraftPicture[],
): void {
  write(of, { pictures });
}

export function draftHere(of: DraftFor): Unsent {
  return book.get(draftKey(of)) ?? NOTHING;
}

/** Every draft here, those last begun last. */
export function draftsHere(): readonly Written[] {
  return [...book.values()];
}

export function forgetDraft(of: DraftFor): void {
  book.delete(draftKey(of));
}

/** For tests: as a fresh page has it. */
export function forgetDrafts(): void {
  book.clear();
}
