/**
 * What the page knows of which of GitHub's two numbered things a reference
 * is (`itemKinds.ts`): asked in batches, kept, and asked again only when it
 * was not known.
 */

import { describe, expect, it, vi } from "vitest";
import type { ItemKindWire } from "../../ipc/links";
import type { IssueReference } from "../../model/github";
import { KIND_ASK_AGAIN_MS, ItemKinds } from "./itemKinds";

const NINE = { owner: "acme", repository: "app", number: 9 };
const TEN = { owner: "acme", repository: "app", number: 10 };

async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await Promise.resolve();
}

describe("ItemKinds", () => {
  it("asks about what is drawn in one tick in one request, and keeps the answers", async () => {
    const resolve = vi.fn((items: readonly IssueReference[]) =>
      Promise.resolve(
        items.map(
          (item): ItemKindWire => (item.number === 9 ? "pull" : "none"),
        ),
      ),
    );
    const kinds = new ItemKinds(resolve, vi.fn());
    const heard = vi.fn();
    kinds.subscribe(NINE, heard);
    kinds.want(NINE);
    kinds.want(TEN);
    kinds.want(NINE);
    expect(kinds.kind(NINE)).toBeUndefined();
    await settle();
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith([NINE, TEN]);
    expect(kinds.kind(NINE)).toBe("pull");
    expect(kinds.kind({ ...TEN, owner: "ACME" })).toBe("none");
    expect(heard).toHaveBeenCalledTimes(1);
    kinds.want(NINE);
    kinds.want(TEN);
    await settle();
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("says a refusal once for its batch, and asks again only after a while", async () => {
    let now = 0;
    const failure = new Error("GitHub refused");
    const resolve = vi
      .fn<
        (items: readonly IssueReference[]) => Promise<readonly ItemKindWire[]>
      >()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce(["issue"]);
    const reportFailure = vi.fn();
    const kinds = new ItemKinds(resolve, reportFailure, () => now);
    kinds.want(NINE);
    await settle();
    expect(reportFailure).toHaveBeenCalledWith(failure);
    expect(kinds.kind(NINE)).toBe("unknown");
    kinds.want(NINE);
    await settle();
    expect(resolve).toHaveBeenCalledTimes(1);
    now = KIND_ASK_AGAIN_MS;
    kinds.want(NINE);
    await settle();
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(kinds.kind(NINE)).toBe("issue");
  });
});
