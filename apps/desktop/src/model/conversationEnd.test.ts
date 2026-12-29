import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "./conversation.js";
import { END_ENTRIES, endBegins } from "./conversationEnd.js";
import { entryId } from "./conversation.js";
import { anAssistantEntry } from "./conversation.testKit.js";

/** `count` answers, each with a call under it when `under`. */
function entries(count: number, under = 0): TranscriptEntry[] {
  return Array.from({ length: count }, (_, index) => [
    anAssistantEntry({ id: entryId(`a${String(index)}`) }),
    ...Array.from({ length: under }, (_each, each) =>
      anAssistantEntry({
        id: entryId(`a${String(index)}.${String(each)}`),
        parent: entryId(`a${String(index)}`),
      }),
    ),
  ]).flat();
}

describe("the end of a conversation", () => {
  it("is its last entries, or all of them when what is left is few", () => {
    expect(endBegins(entries(0), undefined)).toBe(0);
    expect(endBegins(entries(2 * END_ENTRIES), undefined)).toBe(0);
    expect(endBegins(entries(2 * END_ENTRIES + 1), undefined)).toBe(
      END_ENTRIES + 1,
    );
  });

  it("is cut before an entry of the conversation's own, never inside a call's", () => {
    const all = entries(300, 3);
    const begins = endBegins(all, undefined);
    expect(all[begins]).toMatchObject({
      id: `a${String(300 - END_ENTRIES)}`,
      parent: null,
    });
  });

  it("goes back to the entry the view opens on, and as far before it as makes the view whole", () => {
    const all = entries(400);
    expect(endBegins(all, "a200")).toBe(200 - END_ENTRIES / 2);
    expect(endBegins(all, "a390")).toBe(400 - END_ENTRIES);
    // One that is there no more: the view opens on the end.
    expect(endBegins(all, "gone")).toBe(400 - END_ENTRIES);
  });
});
