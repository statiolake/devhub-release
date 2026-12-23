/**
 * The entry tree as the tool calls read it: a commit tells the readers of
 * the parts that changed, and no other.
 */

import { describe, expect, it, vi } from "vitest";
import { entryId } from "../../model/conversation";
import { EntryTreeStore, changedParts, entryTree } from "./entryTree";
import {
  assistant,
  entryEvent,
  tool,
  foldedTranscript,
} from "./transcripts.fixture";

const a = tool("a", "Bash: ls");
const b = tool("b", "Bash: pwd");
const underA = (id: string, text: string) =>
  entryEvent(assistant(id, text, { parent: "a" }));

describe("the entry tree's store", () => {
  it("tells the readers of the calls whose children changed, and no other", () => {
    const first = entryTree(
      foldedTranscript([entryEvent(a), entryEvent(b), underA("a1", "one")]),
      undefined,
    );
    const second = entryTree(
      foldedTranscript([
        entryEvent(a),
        entryEvent(b),
        underA("a1", "one"),
        underA("a2", "two"),
      ]),
      first,
    );
    expect([...changedParts(first, second)]).toEqual([entryId("a")]);
    const store = new EntryTreeStore(first);
    const readsA = vi.fn();
    const readsB = vi.fn();
    store.subscribe(entryId("a"), readsA);
    store.subscribe(entryId("b"), readsB);
    store.set(second);
    expect(store.get()).toBe(second);
    store.publish();
    expect(readsA).toHaveBeenCalledTimes(1);
    expect(readsB).not.toHaveBeenCalled();
    // Committed again with nothing new: nobody is told.
    store.publish();
    expect(readsA).toHaveBeenCalledTimes(1);
  });

  it("tells a call that lost its children, and the calls the plan moved between", () => {
    const withChildren = entryTree(
      foldedTranscript([entryEvent(a), underA("a1", "one")]),
      undefined,
    );
    const without = entryTree(foldedTranscript([entryEvent(a)]), withChildren);
    expect([...changedParts(withChildren, without)]).toEqual([entryId("a")]);
    const planned = (id: string) =>
      entryEvent(
        tool(id, "TodoWrite", { plan: [{ text: "x", status: "pending" }] }),
      );
    const onA = entryTree(
      foldedTranscript([planned("a"), entryEvent(b)]),
      undefined,
    );
    const onB = entryTree(foldedTranscript([planned("a"), planned("b")]), onA);
    expect(new Set(changedParts(onA, onB))).toEqual(
      new Set([entryId("a"), entryId("b")]),
    );
  });
});
