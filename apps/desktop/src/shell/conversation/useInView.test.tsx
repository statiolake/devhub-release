// @vitest-environment jsdom

import { act, fireEvent, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawnAt } from "../cssZoom.testKit";
import { cardInView, useInView } from "./useInView";

const rect = (top: number, bottom: number) =>
  ({ top, bottom, height: bottom - top }) as DOMRect;

describe("a card through its scroller", () => {
  const clip = rect(100, 400);
  it("is in view with half of it, or a good part of a tall one", () => {
    expect(cardInView(rect(150, 250), clip, 0)).toBe(true);
    expect(cardInView(rect(40, 140), clip, 0)).toBe(false);
    expect(cardInView(rect(50, 150), clip, 0)).toBe(true);
    // Tall: 80 px of it is seeing it, less is not.
    expect(cardInView(rect(320, 1000), clip, 0)).toBe(true);
    expect(cardInView(rect(330, 1000), clip, 0)).toBe(false);
    expect(cardInView(rect(500, 600), clip, 0)).toBe(false);
  });

  it("is measured as if the line under the scroller were not there", () => {
    // 30 px of 100 seen over the line; 70 with the line's 40 given back.
    expect(cardInView(rect(370, 470), clip, 0)).toBe(false);
    expect(cardInView(rect(370, 470), clip, 40)).toBe(true);
  });
});

/** Where each element is, by its class. */
let at: Record<string, DOMRect> = {};

beforeEach(() => {
  at = {};
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      // The line takes its 40 px from the scroller while it stands.
      if (this.className === "scroll" && at.scroll !== undefined)
        return rect(
          at.scroll.top,
          at.scroll.bottom - (document.querySelector(".line") ? 40 : 0),
        );
      return at[this.className] ?? rect(0, 0);
    },
  );
  // The next frame is the next turn of the test.
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    queueMicrotask(run);
    return 1;
  });
});
let undo: (() => void) | undefined;
afterEach(() => {
  undo?.();
  undo = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Probe({
  watching,
  cards,
  composer = false,
}: {
  watching: boolean;
  cards: number;
  composer?: boolean;
}) {
  const within = useRef<HTMLDivElement>(null);
  const inView = useInView(
    within,
    { selector: ".card", clip: ".scroll", own: ".line" },
    watching,
  );
  return (
    <div ref={within} data-in-view={String(inView)}>
      <div className="scroll">
        {Array.from({ length: cards }, (_, i) => (
          <div key={i} className="card" />
        ))}
      </div>
      {inView ? null : <div className="line" />}
      {composer ? (
        // A wrapper that draws nothing itself, as the dock's is.
        <div className="wrapper">
          <div className="composer" />
        </div>
      ) : null}
    </div>
  );
}

const inView = (container: HTMLElement) =>
  container.firstElementChild?.getAttribute("data-in-view");
const scrolled = (container: HTMLElement) =>
  act(async () => {
    fireEvent.scroll(container.querySelector(".scroll")!);
    await Promise.resolve();
  });

describe("whether a card is in view", () => {
  it("follows the scroll, and the line's own height does not hold the line up", async () => {
    at = { scroll: rect(100, 400), card: rect(400, 500), line: rect(360, 400) };
    const { container } = render(<Probe watching cards={1} />);
    expect(inView(container)).toBe("false");
    // Scrolled so that 30 px show over the line: with the line gone it
    // would be 70, which is seeing it.
    at.card = rect(330, 430);
    await scrolled(container);
    expect(inView(container)).toBe("true");
    // The line is gone and the scroller has its height back: still in view.
    expect(container.querySelector(".line")).toBeNull();
    await scrolled(container);
    expect(inView(container)).toBe("true");
    at.card = rect(390, 490);
    await scrolled(container);
    expect(inView(container)).toBe("false");
  });

  it("gives back all the room the line takes, down to what is drawn after it", async () => {
    // The line is 22 px high and the composer starts 66 px under its top:
    // 20 px of the card show over the line, 86 without it (42 were only
    // the line's height given back).
    at = {
      scroll: rect(100, 400),
      card: rect(340, 440),
      line: rect(368, 390),
      composer: rect(434, 500),
    };
    const { container } = render(<Probe watching cards={1} composer />);
    expect(inView(container)).toBe("true");
    at.card = rect(380, 480);
    await scrolled(container);
    expect(inView(container)).toBe("false");
  });

  it.each([1, 2])(
    "measures a card that glides in where it comes to rest, at zoom %i",
    (zoom) => {
      undo = drawnAt(zoom);
      // Drawn 250 px under its place, in the first frame of its glide.
      at = {
        scroll: rect(100 * zoom, 400 * zoom),
        card: rect(500 * zoom, 600 * zoom),
      };
      vi.spyOn(window, "getComputedStyle").mockImplementation(
        (element) =>
          ({
            transform:
              element.className === "card"
                ? "matrix(1, 0, 0, 1, 0, 250)"
                : "none",
          }) as CSSStyleDeclaration,
      );
      const { container } = render(<Probe watching cards={1} />);
      expect(inView(container)).toBe("true");
    },
  );

  it("forgets a card that was taken away, and sees one drawn later", async () => {
    at = { scroll: rect(100, 400), card: rect(150, 250) };
    const { container, rerender } = render(<Probe watching cards={1} />);
    expect(inView(container)).toBe("true");
    rerender(<Probe watching cards={0} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(inView(container)).toBe("false");
    rerender(<Probe watching cards={1} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(inView(container)).toBe("true");
  });

  it("says nothing is in view while it is not watching", () => {
    at = { scroll: rect(100, 400), card: rect(150, 250) };
    const { container } = render(<Probe watching={false} cards={1} />);
    expect(inView(container)).toBe("false");
  });
});
