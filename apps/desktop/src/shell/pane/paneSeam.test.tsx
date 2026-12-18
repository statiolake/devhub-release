// @vitest-environment jsdom

/**
 * A tree's seam (`PaneSeam.tsx`): a drag shares its split out by where the
 * pointer is, keeps each pane its least, and shields the browsers' pages
 * for as long as it lasts and no longer.
 */

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { PixelSeam } from "../../model/layoutTree";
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

// Two panes side by side in a 1000-pixel split at the region's origin.
const SEAM: PixelSeam = {
  path: [],
  index: 0,
  axis: "row",
  line: { x: 499, y: 0, width: 1, height: 600 },
  split: { x: 0, y: 0, width: 1000, height: 600 },
  shares: [0.5, 0.5],
  room: 999,
};

function seamDrawn() {
  const said = {
    previews: [] as (readonly number[])[],
    commits: [] as (readonly number[])[],
    cancels: 0,
  };
  const { container } = render(
    <div>
      <PaneSeam
        seam={SEAM}
        dragging={false}
        least={100}
        onPreview={(shares) => said.previews.push(shares)}
        onCommit={(shares) => said.commits.push(shares)}
        onCancel={() => (said.cancels += 1)}
        onEqualize={() => undefined}
      />
    </div>,
  );
  const handle = container.querySelector<HTMLElement>(".pane-border")!;
  const at = (type: string, clientX: number) => {
    act(() => {
      handle.dispatchEvent(
        new PointerEvent(type, { pointerId: 1, clientX, bubbles: true }),
      );
    });
  };
  return { handle, said, at };
}

const shielded = () => document.body.classList.contains("is-resizing-pane-row");

describe("a tree's seam", () => {
  it("shares its split out where the pointer goes, each pane keeping its least, and commits where it is let go", () => {
    const { handle, said, at } = seamDrawn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
    expect(shielded()).toBe(true);
    at("pointermove", 300);
    at("pointermove", 20);
    at("pointerup", 20);
    expect(said.previews).toEqual([
      [0.3, 0.7],
      [0.1, 0.9],
    ]);
    expect(said.commits).toEqual([[0.1, 0.9]]);
    expect(shielded()).toBe(false);
  });

  it("commits nothing for a press let go without a move", () => {
    const { handle, said, at } = seamDrawn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
    at("pointerup", 500);
    expect(said.commits).toEqual([]);
    expect(said.cancels).toBe(1);
    expect(shielded()).toBe(false);
  });

  it("ends the drag and the shield when the window loses the focus mid-drag, and hears no more of that pointer", () => {
    const { handle, said, at } = seamDrawn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
    at("pointermove", 400);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(shielded()).toBe(false);
    expect(said.cancels).toBe(1);
    at("pointermove", 300);
    at("pointerup", 300);
    expect(said.previews).toEqual([[0.4, 0.6]]);
    expect(said.commits).toEqual([]);
  });

  it("ends the drag when its pointer capture is lost", () => {
    const { handle, said, at } = seamDrawn();
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 500 });
    at("pointermove", 400);
    at("lostpointercapture", 400);
    expect(shielded()).toBe(false);
    expect(said.commits).toEqual([]);
    expect(said.cancels).toBe(1);
  });
});
