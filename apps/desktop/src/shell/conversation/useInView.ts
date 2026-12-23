/**
 * Whether something that matches `selector` in `within` is in view now: at
 * least half of it, or a good part of a tall one. It follows what is drawn
 * and taken away while `watching`, and what the person scrolls to.
 *
 * The waiting line over the composer stands only while no request card is
 * in view: a line that points up at a card the person is looking at says
 * nothing (`docs/agent-gui.md`).
 *
 * What is measured is the card against the part of its scroller (`clip`)
 * the person would see were the line not there: the line (`own`) takes its
 * height from the scroller while it stands, and that must not be what keeps
 * the card out of view, or the line would hold itself up. And it is measured
 * where the layout has it: a card that just came glides up from below
 * (`followGlide.ts`), and the end of a glide is no event to measure again on.
 */

import { useEffect, useState, type RefObject } from "react";
import { translatedY } from "./followGlide";

/** A part of a tall thing this high counts as seeing it, in CSS px. */
const ENOUGH = 80;

export interface InViewOf {
  /** What matches is looked for. */
  readonly selector: string;
  /** The scroller it is seen through: the closest one to each. */
  readonly clip: string;
  /** What stands under the scroller only while nothing is in view. */
  readonly own: string;
}

/** What of a box says whether it is seen. */
type Span = Pick<DOMRect, "top" | "bottom" | "height">;

/** Whether `card` is in view through its scroller, `spared` px taller than it is drawn. */
export function cardInView(card: Span, clip: Span, spared: number): boolean {
  const seen =
    Math.min(card.bottom, clip.bottom + spared) - Math.max(card.top, clip.top);
  return seen > 0 && seen >= Math.min(card.height / 2, ENOUGH);
}

/** Where the layout has `card` in `scroller`, whatever is moving it there now. */
function restingSpan(card: HTMLElement, scroller: Element): Span {
  let moved = 0;
  for (
    let part: HTMLElement | null = card;
    part !== null && part !== scroller;
    part = part.parentElement
  )
    moved += translatedY(part);
  const { top, bottom, height } = card.getBoundingClientRect();
  return { top: top - moved, bottom: bottom - moved, height };
}

/**
 * The room `line` takes where it stands: down to the next thing drawn
 * after it (the space that sets it off included), which is what its
 * scroller gets back when it goes. What follows may be a wrapper that
 * draws nothing itself: the first thing drawn is looked for inside it.
 */
function roomOf(line: HTMLElement): number {
  const { top, height } = line.getBoundingClientRect();
  for (
    let next = line.nextElementSibling;
    next !== null;
    next = next.nextElementSibling
  )
    for (const one of [next, ...next.querySelectorAll("*")])
      if (one.getBoundingClientRect().height > 0)
        return Math.max(height, one.getBoundingClientRect().top - top);
  return height;
}

export function useInView(
  within: RefObject<HTMLElement | null>,
  { selector, clip, own }: InViewOf,
  watching: boolean,
): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const root = within.current;
    if (!watching || root === null) {
      setInView(false);
      return;
    }
    const measure = () => {
      const line = root.querySelector<HTMLElement>(own);
      const spared = line === null ? 0 : roomOf(line);
      setInView(
        [...root.querySelectorAll<HTMLElement>(selector)].some((card) => {
          const scroller = card.closest(clip);
          return (
            scroller !== null &&
            cardInView(
              restingSpan(card, scroller),
              scroller.getBoundingClientRect(),
              spared,
            )
          );
        }),
      );
    };
    let frame: number | undefined;
    const soon = () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    };
    measure();
    // Scrolled (a scroll does not bubble: caught on its way down), drawn
    // later or taken away (a chunk of the transcript, a card answered),
    // or the pane resized.
    root.addEventListener("scroll", soon, { capture: true, passive: true });
    const drawn = new MutationObserver(soon);
    drawn.observe(root, { childList: true, subtree: true });
    const sized =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(soon);
    sized?.observe(root);
    return () => {
      root.removeEventListener("scroll", soon, { capture: true });
      drawn.disconnect();
      sized?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [within, selector, clip, own, watching]);
  return inView;
}
