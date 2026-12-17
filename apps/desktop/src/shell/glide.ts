/**
 * Things that change place glide there: FLIP measured against the committed
 * layout (docs/motion.md).
 *
 * Around each commit that brings a new `cause`, every element under
 * `container` that `selector` finds is measured where the layout put it —
 * its place in the container's content, so a scroll is not a move, and with the transform it
 * is gliding on taken off, so a glide is not mistaken for the layout — and
 * one that was somewhere else is put back there by a transform and let go to
 * its place. Where it was is where it was *seen*: its place as the commit
 * began, plus how far a glide still running had it then. A change that
 * arrives mid-glide therefore starts the next glide from exactly where the
 * element is drawn, and every glide ends exactly on the layout: nothing
 * jumps at either end, and nothing moves twice to one change.
 *
 * What arrives (a key not seen before, after the first commit) rises in
 * where it is; what leaves is gone. Under Reduce Motion nothing glides and
 * nothing rises. Keys are the element's identity across commits, so an
 * element drawn anew (a card that changed lanes) glides from where its
 * predecessor was.
 *
 * Only transform and opacity are animated, and only on the elements named:
 * name the leaves (a card, a heading), not what contains them, or a child
 * would glide twice — its own and its parent's.
 */

import { useLayoutEffect, useRef, type RefObject } from "react";

/** How long a glide takes, and its easing: `--motion-slow`, standard. */
export const GLIDE_MS = 240;
const GLIDE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
/** What arrives: `--motion-base`, rising `--motion-rise`, entering. */
const ARRIVE_MS = 180;
const ARRIVE_EASING = "cubic-bezier(0.16, 1, 0.3, 1)";
const ARRIVE_RISE_PX = 6;

/** Closer than this is the same place: sub-pixel rounding, not a move. */
const STILL_PX = 0.5;

interface Place {
  readonly x: number;
  readonly y: number;
}

function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** How far the element's transform has it translated now. */
function translation(element: HTMLElement): Place {
  const transform = getComputedStyle(element).transform;
  if (transform === "" || transform === "none") return { x: 0, y: 0 };
  const matrix = new DOMMatrixReadOnly(transform);
  return { x: matrix.m41, y: matrix.m42 };
}

/** Where the layout put `element` in `container`'s content. */
function placeOf(
  element: HTMLElement,
  container: HTMLElement,
  box: DOMRect,
): Place {
  const rect = element.getBoundingClientRect();
  const moved = translation(element);
  // A container drawn scaled (the plan fitted to its pane) measures in the
  // window's pixels what it lays out, and what a transform moves, in its own.
  const scale =
    container.offsetWidth > 0 && box.width > 0
      ? box.width / container.offsetWidth
      : 1;
  return {
    x: (rect.left - box.left) / scale - moved.x + container.scrollLeft,
    y: (rect.top - box.top) / scale - moved.y + container.scrollTop,
  };
}

export function useGlide(
  container: RefObject<HTMLElement | null>,
  selector: string,
  keyOf: (element: HTMLElement) => string | undefined,
  /**
   * What moves things: a commit whose `cause` is not the last committed
   * one's glides what changed place and raises what arrived. Nothing is
   * measured for any other commit: the places a glide starts from are read
   * in the render that brings the new cause, while the document still shows
   * the last commit, and the places it ends on right after its own commit.
   * `undefined` is "not ready yet" (the Sidebar before the Orchestrator's
   * board is read): nothing moves, and the first cause after it moves
   * nothing either.
   */
  cause: string | undefined,
  options: {
    /**
     * A glide longer than this many pixels passes over the rows between
     * its ends, so it dips to faint on the way (opacity 1, 0.3, 1) and the
     * words it crosses stay readable. Absent: nothing dips.
     */
    readonly dimBeyond?: number;
    /**
     * How what arrives arrives: rising (a row, a card: the default) or
     * growing from `--motion-scale-in` in its place (a tab).
     */
    readonly arrival?: "rise" | "scale";
  } = {},
): void {
  const { dimBeyond, arrival: arrives } = options;
  // The cause of the last commit; nothing before the first.
  const committed = useRef<{ readonly cause: string | undefined }>(undefined);
  const glides = useRef(new WeakMap<HTMLElement, Animation>());
  // The changes of place still running (not the arrivals): what an arrival
  // waits for.
  const moving = useRef(new Set<Animation>());

  // Where everything is now, read in the render that will move it, before
  // React changes the document: the last commit's layout, as it is drawn
  // this moment (a resize since that commit included). A render of the same
  // cause reads nothing, so a commit that moves nothing forces no layout.
  const last = committed.current;
  const element = container.current;
  const before =
    last !== undefined &&
    last.cause !== undefined &&
    cause !== undefined &&
    cause !== last.cause &&
    element !== null &&
    typeof element.animate === "function" &&
    !reducedMotion()
      ? measure(element, selector, keyOf)
      : undefined;

  useLayoutEffect(() => {
    committed.current = { cause };
    const element = container.current;
    if (!element || before === undefined) return;
    const box = element.getBoundingClientRect();
    const arrivals: HTMLElement[] = [];
    for (const item of element.querySelectorAll<HTMLElement>(selector)) {
      const key = keyOf(item);
      if (key === undefined) continue;
      const place = placeOf(item, element, box);
      const track = (animation: Animation) => {
        glides.current.set(item, animation);
        animation.onfinish = () => {
          if (glides.current.get(item) === animation)
            glides.current.delete(item);
        };
      };
      const was = before.get(key);
      if (was === undefined) {
        arrivals.push(item);
        continue;
      }
      // Where it is drawn now: its last place, and the glide it is on.
      const running = glides.current.get(item);
      const offset = running ? translation(item) : { x: 0, y: 0 };
      const dx = was.x + offset.x - place.x;
      const dy = was.y + offset.y - place.y;
      if (running !== undefined) {
        running.cancel();
        moving.current.delete(running);
      }
      glides.current.delete(item);
      if (Math.abs(dx) < STILL_PX && Math.abs(dy) < STILL_PX) continue;
      const from = `translate(${String(dx)}px, ${String(dy)}px)`;
      const crossing =
        dimBeyond !== undefined && Math.hypot(dx, dy) > dimBeyond;
      const glide = item.animate(
        crossing
          ? [
              { transform: from, opacity: 1 },
              { opacity: 0.3, offset: 0.4 },
              { transform: "none", opacity: 1 },
            ]
          : [{ transform: from }, { transform: "none" }],
        { duration: GLIDE_MS, easing: GLIDE_EASING },
      );
      track(glide);
      moving.current.add(glide);
      const settled = () => {
        moving.current.delete(glide);
      };
      glide.addEventListener?.("finish", settled);
      glide.addEventListener?.("cancel", settled);
    }
    // What arrives comes into a place that is clear: until every row that is
    // making room for it has got out of the way, it is not drawn at all
    // (opacity 0 through the delay), so in no frame is it over a row still
    // passing through its slot. Then it rises in, in its place.
    const wait = Math.max(
      0,
      ...[...moving.current].map(
        (glide) => GLIDE_MS - Number(glide.currentTime ?? 0),
      ),
    );
    for (const item of arrivals) {
      const arrival = item.animate(
        [
          {
            opacity: 0,
            transform:
              arrives === "scale"
                ? "scale(var(--motion-scale-in))"
                : `translateY(${ARRIVE_RISE_PX}px)`,
          },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: ARRIVE_MS,
          easing: ARRIVE_EASING,
          delay: wait,
          fill: "backwards",
        },
      );
      glides.current.set(item, arrival);
      arrival.onfinish = () => {
        if (glides.current.get(item) === arrival) glides.current.delete(item);
      };
    }
  }, [container, selector, keyOf, cause, before, dimBeyond, arrives]);
}

function measure(
  element: HTMLElement,
  selector: string,
  keyOf: (element: HTMLElement) => string | undefined,
): Map<string, Place> {
  const box = element.getBoundingClientRect();
  const now = new Map<string, Place>();
  for (const item of element.querySelectorAll<HTMLElement>(selector)) {
    const key = keyOf(item);
    if (key !== undefined) now.set(key, placeOf(item, element, box));
  }
  return now;
}
