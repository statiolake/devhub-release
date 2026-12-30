/**
 * Things that change place glide there: FLIP measured against the committed
 * layout (`docs/motion.md`, "Start and end equal the layout").
 *
 * Keys are the element's identity across commits, so an element drawn anew (a
 * card that changed lanes) glides from where its predecessor was.
 */

import { useLayoutEffect, useRef, type RefObject } from "react";
import { arrive, IN_PLACE, motionEase, motionMs, STILL_PX } from "./motion";
import { reducedMotion } from "./reducedMotion";
import type { Point } from "../model/geometry";

/** 0 where the tokens are not there, and nothing glides. */
const glideMs = () => motionMs("--motion-slow");

/** How far the element's transform has it translated now, in px. */
export function translation(element: HTMLElement): Point {
  const of = /^matrix(3d)?\(([^)]*)\)$/u.exec(
    getComputedStyle(element).transform,
  );
  if (of === null) return { x: 0, y: 0 };
  const values = of[2]!.split(",").map(Number);
  const at = of[1] === undefined ? 4 : 12;
  return { x: values[at] ?? 0, y: values[at + 1] ?? 0 };
}

function placeOf(
  element: HTMLElement,
  container: HTMLElement,
  box: DOMRect,
): Point {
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
   * What moves things: a commit whose `cause` is not the last committed one's.
   * `undefined` is "not ready yet" (the Sidebar before the Orchestrator's board
   * is read): nothing moves, and the first cause after it moves nothing either.
   */
  cause: string | undefined,
  options: {
    /**
     * A glide longer than this many pixels passes over the rows between its
     * ends, so it dips to faint on the way and the words it crosses stay
     * readable.
     */
    readonly dimBeyond?: number;
    /**
     * How what arrives arrives (`arrive`): rising as it grows (a row, a
     * card: the default) or only growing, in its place (a tab).
     */
    readonly arrival?: "rise" | "scale";
  } = {},
): void {
  const { dimBeyond, arrival: arrives } = options;
  const committed = useRef<{ readonly cause: string | undefined }>(undefined);
  const glides = useRef(new WeakMap<HTMLElement, Animation>());
  // The changes of place still running (not the arrivals): what an arrival
  // waits for.
  const moving = useRef(new Set<Animation>());

  // Read in the render, before React changes the document: the last commit's
  // layout as it is drawn this moment (a resize since that commit included).
  const last = committed.current;
  const element = container.current;
  const before =
    last !== undefined &&
    last.cause !== undefined &&
    cause !== undefined &&
    cause !== last.cause &&
    element !== null &&
    typeof element.animate === "function" &&
    glideMs() > 0
      ? measure(element, selector, keyOf)
      : undefined;

  useLayoutEffect(() => {
    committed.current = { cause };
    const element = container.current;
    if (!element || before === undefined) return;
    const box = element.getBoundingClientRect();
    const duration = glideMs();
    const still = reducedMotion();
    const arrivals: HTMLElement[] = [];
    const track = (item: HTMLElement, animation: Animation) => {
      glides.current.set(item, animation);
      animation.onfinish = () => {
        if (glides.current.get(item) === animation) glides.current.delete(item);
      };
    };
    for (const item of element.querySelectorAll<HTMLElement>(selector)) {
      const key = keyOf(item);
      if (key === undefined) continue;
      const place = placeOf(item, element, box);

      const was = before.get(key);
      if (was === undefined) {
        arrivals.push(item);
        continue;
      }
      if (still) continue;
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
              IN_PLACE,
            ]
          : [{ transform: from }, { transform: "none" }],
        { duration, easing: motionEase("--ease-standard") },
      );
      track(item, glide);
      moving.current.add(glide);
      const settled = () => {
        moving.current.delete(glide);
      };
      glide.addEventListener?.("finish", settled);
      glide.addEventListener?.("cancel", settled);
    }
    // Drawn once its place is clear (`docs/motion.md`).
    const wait = Math.max(
      0,
      ...[...moving.current].map(
        (glide) => duration - Number(glide.currentTime ?? 0),
      ),
    );
    for (const item of arrivals) {
      const arrival = arrive(item, {
        rises: arrives !== "scale",
        delayMs: wait,
      });
      if (arrival === undefined) continue;
      track(item, arrival);
    }
  }, [container, selector, keyOf, cause, before, dimBeyond, arrives]);
}

function measure(
  element: HTMLElement,
  selector: string,
  keyOf: (element: HTMLElement) => string | undefined,
): Map<string, Point> {
  const box = element.getBoundingClientRect();
  const now = new Map<string, Point>();
  for (const item of element.querySelectorAll<HTMLElement>(selector)) {
    const key = keyOf(item);
    if (key !== undefined) now.set(key, placeOf(item, element, box));
  }
  return now;
}
