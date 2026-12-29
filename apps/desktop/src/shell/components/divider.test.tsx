// @vitest-environment jsdom

/**
 * A divider (`Divider.tsx`) and what it follows the pointer by
 * (`window/pointerDrag.ts`): it moves by what the pointer has moved since it
 * took hold, for as long as the pointer is held and whatever else happens in
 * the window meanwhile, and what is drawn when the pointer lets go stays.
 */

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { drawnAt } from "../cssZoom.testKit";
import { Divider } from "./Divider";

beforeAll(() => {
  // jsdom has no pointer capture; a divider only asks for it.
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
});
afterEach(cleanup);

function drawn(axis: "row" | "column" = "row") {
  const said: (number | "kept" | "back")[] = [];
  const view = render(
    <Divider
      className="under-test"
      axis={axis}
      take={() => ({
        to: (delta) => said.push(delta),
        end: (kept) => said.push(kept ? "kept" : "back"),
      })}
    />,
  );
  const handle = view.container.querySelector<HTMLElement>(".under-test")!;
  return {
    said,
    handle,
    view,
    press: (more: PointerEventInit = {}) =>
      fireEvent.pointerDown(handle, {
        button: 0,
        buttons: 1,
        pointerId: 1,
        clientX: 500,
        clientY: 40,
        ...more,
      }),
    /** The rest of the drag, wherever in the window it is heard. */
    at: (type: string, more: PointerEventInit = {}) => {
      act(() => {
        window.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            buttons: type === "pointermove" ? 1 : 0,
            ...more,
          }),
        );
      });
    },
  };
}

const held = () =>
  [...document.body.classList].filter((name) => name.startsWith("is-"));

describe("a divider", () => {
  it("moves by what the pointer has moved since it took hold, and keeps what is drawn when it lets go", () => {
    const { said, handle, press, at } = drawn();
    press({ clientX: 503 });
    expect(handle.setPointerCapture).toHaveBeenCalledWith(1);
    expect(handle).toHaveAttribute("data-dragging");
    expect(held()).toEqual(["is-resizing-row"]);
    at("pointermove", { clientX: 513 });
    at("pointermove", { clientX: 403 });
    at("pointerup", { clientX: 403 });
    expect(said).toEqual([10, -100, "kept"]);
    expect(handle).not.toHaveAttribute("data-dragging");
    expect(held()).toEqual([]);
    at("pointermove", { clientX: 700 });
    expect(said).toHaveLength(3);
  });

  it("is moved along its own axis", () => {
    const { said, press, at } = drawn("column");
    press();
    expect(held()).toEqual(["is-resizing-column"]);
    at("pointermove", { clientX: 900, clientY: 60 });
    expect(said).toEqual([20]);
    at("pointerup");
  });

  it("moves by its own pixels in a region drawn larger", () => {
    const undo = drawnAt(2);
    try {
      const { said, press, at } = drawn();
      press({ clientX: 500 });
      at("pointermove", { clientX: 540 });
      expect(said).toEqual([20]);
      at("pointerup");
    } finally {
      undo();
    }
  });

  it("goes on when the window loses the focus with the button held: the keys went back to the page beside it", () => {
    const { said, press, at } = drawn();
    press();
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    at("pointermove", { clientX: 440 });
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    at("pointermove", { clientX: 420 });
    at("pointerup", { clientX: 420 });
    expect(said).toEqual([-60, -80, "kept"]);
  });

  for (const [how, type, more] of [
    ["a release this window never heard", "pointermove", { buttons: 0 }],
    ["the pointer cancelled", "pointercancel", {}],
    ["its capture lost", "lostpointercapture", {}],
  ] as const)
    it(`ends where it was drawn on ${how}, and hears no more of that pointer`, () => {
      const { said, press, at } = drawn();
      press();
      at("pointermove", { clientX: 440 });
      at(type, { clientX: 100, ...more });
      expect(said).toEqual([-60, "kept"]);
      expect(held()).toEqual([]);
      at("pointermove", { clientX: 300 });
      at("pointerup", { clientX: 300 });
      expect(said).toHaveLength(2);
    });

  it("puts back what it moved when it goes while it is dragged", () => {
    const { said, view, press, at } = drawn();
    press();
    at("pointermove", { clientX: 440 });
    view.unmount();
    expect(said).toEqual([-60, "back"]);
    expect(held()).toEqual([]);
  });

  it("does nothing for a press that moves nothing, another button or another pointer, and a press never takes the keys", () => {
    const { said, press, at } = drawn();
    // `fireEvent` says false for a press whose default was prevented.
    expect(press()).toBe(false);
    at("pointermove", { clientX: 500 });
    at("pointermove", { clientX: 300, pointerId: 0 });
    at("pointerup", { clientX: 300, pointerId: 0 });
    expect(held()).toEqual(["is-resizing-row"]);
    at("pointerup", { clientX: 500 });
    press({ button: 2, buttons: 2 });
    expect(held()).toEqual([]);
    expect(said).toEqual([]);
  });
});
