/**
 * The end of a conversation: what is sent of it first to a page that has
 * none of it, over a network, where all of a long one takes seconds
 * (`main/web/webConversations.ts`).
 *
 * It is cut before an entry of the conversation's own, never inside a call's:
 * so the entries before it and these, put together, are the conversation
 * again. What stands under a call before the cut, or asks about one, is
 * drawn once that call is there.
 */

import { entryParent, type TranscriptEntry } from "./conversation.js";

/** How many of the conversation's own entries the end is: more than a screen of the shortest. */
export const END_ENTRIES = 50;

/**
 * Where the end of `entries` begins, for a view that opens at it, or on
 * `opensAt` when that is given: then with as much before it as makes the view
 * whole. 0 is all of them: what is left before it is not worth an answer of
 * its own.
 */
export function endBegins(
  entries: readonly TranscriptEntry[],
  opensAt: string | undefined,
): number {
  let opened =
    opensAt === undefined || !entries.some((entry) => entry.id === opensAt);
  let begins = 0;
  let wanted = END_ENTRIES;
  let before = 0;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]!;
    if (entryParent(entry) !== null) continue;
    if (opened && wanted <= 0) {
      before += 1;
      if (before > END_ENTRIES) return begins;
      continue;
    }
    begins = index;
    wanted -= 1;
    if (entry.id === opensAt) {
      opened = true;
      wanted = Math.max(wanted, END_ENTRIES / 2);
    }
  }
  return 0;
}
