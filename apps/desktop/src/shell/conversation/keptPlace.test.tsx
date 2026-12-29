// @vitest-environment jsdom

/**
 * A long conversation read somewhere above its end, whose region goes and
 * comes back (`followScroll.ts`): the place is the entry's, wherever its
 * chunk is laid out and whether or not that chunk is filled yet.
 */

import { fakeResizeObserver } from "../resizing.testKit";
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { keepView, takeView } from "../window/keptViews";
import { CHUNK_CLASS, CHUNKS_CLASS, UNFILLED } from "./chunkElements";
import { useFollowScroll } from "./followScroll";

const ENTRY_PX = 100;
const CHUNK_PX = 3 * ENTRY_PX;

let observers: ReturnType<typeof fakeResizeObserver>;
beforeEach(() => {
  observers = fakeResizeObserver();
});
afterEach(() => {
  cleanup();
  observers.restore();
});

function laidOut(
  element: HTMLElement | null,
  top: number,
  height: number,
  parent: () => Element | null,
) {
  if (element === null) return;
  for (const [name, get] of [
    ["offsetTop", () => top],
    ["offsetHeight", () => height],
    ["offsetParent", parent],
  ] as const)
    Object.defineProperty(element, name, { get, configurable: true });
}

/** The entry it said it opens on, as last drawn. */
let opensAt: string | undefined;

/**
 * Four chunks of three entries, `c0.0` … `c3.2`. As in the browser, a chunk
 * is its entries' offset parent, but for the last, which is never skipped.
 */
function Conversation({
  name,
  filled,
}: {
  readonly name: string;
  readonly filled: readonly number[];
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  ({ opensAt } = useFollowScroll({
    scroller,
    content,
    hidden: false,
    revision: filled,
    kept: name,
  }));
  const inScroller = () => scroller.current;
  return (
    <div
      className="kept"
      ref={(element) => {
        scroller.current = element;
        if (element === null) return;
        for (const [side, px] of [
          ["clientHeight", 200],
          ["scrollHeight", 4 * CHUNK_PX],
        ] as const)
          Object.defineProperty(element, side, {
            value: px,
            configurable: true,
          });
      }}
    >
      <div ref={content} className="kept-content">
        <div
          className={CHUNKS_CLASS}
          ref={(element) => laidOut(element, 0, 4 * CHUNK_PX, inScroller)}
        >
          {[0, 1, 2, 3].map((chunk) => (
            <div
              key={chunk}
              className={CHUNK_CLASS}
              {...{
                [UNFILLED]: filled.includes(chunk) ? undefined : `c${chunk}.0`,
              }}
              ref={(element) =>
                laidOut(element, chunk * CHUNK_PX, CHUNK_PX, inScroller)
              }
            >
              {filled.includes(chunk) &&
                [0, 1, 2].map((index) => (
                  <div
                    key={index}
                    data-entry-id={`c${chunk}.${index}`}
                    ref={(element) =>
                      laidOut(
                        element,
                        index * ENTRY_PX + (chunk === 3 ? 3 * CHUNK_PX : 0),
                        ENTRY_PX,
                        chunk === 3 ? inScroller : () => element!.parentElement,
                      )
                    }
                  />
                ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const kept = () => document.querySelector<HTMLElement>(".kept")!;

function wheelTo(top: number) {
  kept().dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
  kept().scrollTop = top;
  kept().dispatchEvent(new Event("scroll"));
}

it("is kept by the entry inside its chunk, however far down the chunk is", () => {
  for (const [top, entry] of [
    [2 * CHUNK_PX + ENTRY_PX + 30, "c2.1"],
    [3 * CHUNK_PX + 30, "c3.0"],
  ] as const) {
    const view = render(
      <Conversation name="conversation:k1" filled={[0, 1, 2, 3]} />,
    );
    wheelTo(top);
    view.unmount();
    expect(takeView("conversation:k1")).toEqual({ entry, offset: 30 });
  }
});

it("opens on the kept entry once its chunk is filled, and names it for that chunk to be filled first", () => {
  keepView("conversation:k2", { entry: "c1.2", offset: 40 });
  const view = render(<Conversation name="conversation:k2" filled={[]} />);
  expect(opensAt).toBe("c1.2");
  view.rerender(<Conversation name="conversation:k2" filled={[1, 3]} />);
  observers.resized(document.querySelector(".kept-content")!);
  expect(kept().scrollTop).toBe(CHUNK_PX + 2 * ENTRY_PX + 40);
});

it("is kept by the entry a chunk starts with when that chunk is not filled yet", () => {
  const view = render(<Conversation name="conversation:k3" filled={[3]} />);
  expect(opensAt).toBeUndefined();
  wheelTo(CHUNK_PX + 150);
  view.unmount();
  expect(takeView("conversation:k3")).toEqual({ entry: "c1.0", offset: 150 });
});
