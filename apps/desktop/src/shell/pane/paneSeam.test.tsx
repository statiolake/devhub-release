// @vitest-environment jsdom

/**
 * A tree's seam (`PaneSeam.tsx`), laid as the tree lays it: a drag shares
 * its two panes' room out by how far the pointer goes, each keeping its
 * least, and what is let go is what it asked for last. How a divider follows
 * the pointer is `components/divider.test.tsx`'s, and what the tree gives for
 * what is asked `model/windowLayout.test.ts`'s (`dividedSizes`).
 */

import { aPageId } from "../../model/ids.testKit";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { layOutPixels } from "../../model/layoutPlaces";
import type { LayoutTab } from "../../model/layoutShape";
import { PaneSeam } from "./PaneSeam";

beforeAll(() => {
  // jsdom has no pointer capture; the seam only asks for it.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  // Nor pointer events: one is a mouse event with a pointer's id.
  globalThis.PointerEvent ??= class extends MouseEvent {
    readonly pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
    }
  } as unknown as typeof PointerEvent;
});
afterEach(cleanup);

/** Two panes side by side in 1000 pixels and the seam's one. */
const tab: LayoutTab = {
  focused: aPageId("a"),
  root: {
    kind: "split",
    axis: "row",
    children: [
      { node: { kind: "pane", id: aPageId("a"), of: "terminal" }, weight: 1 },
      { node: { kind: "pane", id: aPageId("b"), of: "terminal" }, weight: 1 },
    ],
  },
};

function seamDrawn() {
  const said = {
    previews: [] as (readonly number[])[],
    commits: [] as (readonly number[])[],
    cancels: 0,
  };
  function Tree() {
    const [sizes, setSizes] = useState<readonly number[]>();
    const { seams } = layOutPixels(
      tab,
      { x: 0, y: 0, width: 1001, height: 600 },
      1,
      sizes === undefined ? undefined : { path: "", sizes },
    );
    return (
      <PaneSeam
        seam={seams[0]!}
        least={100}
        onPreview={(asked) => {
          said.previews.push(asked);
          setSizes(asked);
        }}
        onCommit={(asked) => said.commits.push(asked)}
        onCancel={() => (said.cancels += 1)}
        onEqualize={() => undefined}
      />
    );
  }
  const { container } = render(<Tree />);
  const handle = container.querySelector<HTMLElement>(".pane-border")!;
  /** Each event in turn, and what they changed drawn after the last. */
  const at = (...events: readonly (readonly [string, number])[]) => {
    act(() => {
      for (const [type, clientX] of events)
        handle.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            clientX,
            buttons: type === "pointermove" ? 1 : 0,
            bubbles: true,
          }),
        );
    });
  };
  return { handle, said, at };
}

describe("a tree's seam", () => {
  it("shares its two panes' room by how far the pointer goes, each keeping its least, and commits where it is let go", () => {
    const { handle, said, at } = seamDrawn();
    // Taken hold of a few pixels off its line: it does not jump to it.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 503 });
    at(["pointermove", 303]);
    expect(handle.style.left).toBe("300px");
    at(["pointermove", 20]);
    at(["pointerup", 20]);
    expect(said.previews).toEqual([
      [300, 700],
      [100, 900],
    ]);
    expect(said.commits).toEqual([[100, 900]]);
    expect(said.cancels).toBe(0);
  });

  it("commits nothing for a press let go without a move", () => {
    const { handle, said, at } = seamDrawn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
    at(["pointerup", 500]);
    expect(said).toEqual({ previews: [], commits: [], cancels: 0 });
  });

  it("commits where it was let go when the last move and the release come together, with nothing drawn between them", () => {
    const { handle, said, at } = seamDrawn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
    at(["pointermove", 700], ["pointermove", 300], ["pointerup", 300]);
    expect(said.commits).toEqual([[300, 700]]);
    expect(handle.style.left).toBe("300px");
  });
});
