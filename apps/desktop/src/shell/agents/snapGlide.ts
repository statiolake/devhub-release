/**
 * How the Smart Buttons' box goes onto the composer's edge mid-drag, and comes
 * off it.
 *
 * Only the two moments its place (`right`/`bottom`) jumps are animated: the box
 * is drawn where it was a frame before, by a `transform` that makes up the
 * jump, and that offset is then let go of. The place itself is never animated,
 * so nothing is laid out again for the motion and the box goes on following the
 * pointer one to one while the offset springs back.
 *
 * It reads the box as drawn (its `right`/`bottom`, and `data-dragging` /
 * `data-anchored`) after each render, so it is told nothing and adds no render
 * of its own.
 */

import { clamp } from "../../model/clamp";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { motionMs } from "../motion";
import { reducedMotion } from "../reducedMotion";
import type { Edges, Point } from "../../model/geometry";

/** Per unit mass: about 12% overshoot, at rest in about a third of a second. */
export const SNAP_OUT_SPRING = { stiffness: 380, damping: 22 } as const;

/** In px and px/s. */
const REST = { offset: 0.5, speed: 8 } as const;

/** The longest frame a step takes, so a stalled tab does not fling the box. */
const MAX_STEP_S = 1 / 30;

export function easeOutCubic(t: number): number {
  const clamped = clamp(t, 0, 1);
  return 1 - (1 - clamped) ** 3;
}

interface Sway {
  readonly offset: Point;
  readonly velocity: Point;
}

/** `dt` in seconds. */
export function springStep({ offset, velocity }: Sway, dt: number): Sway {
  const step = Math.min(dt, MAX_STEP_S);
  const { stiffness, damping } = SNAP_OUT_SPRING;
  const vx = velocity.x + (-stiffness * offset.x - damping * velocity.x) * step;
  const vy = velocity.y + (-stiffness * offset.y - damping * velocity.y) * step;
  return {
    offset: { x: offset.x + vx * step, y: offset.y + vy * step },
    velocity: { x: vx, y: vy },
  };
}

export function springAtRest({ offset, velocity }: Sway): boolean {
  return (
    Math.hypot(offset.x, offset.y) < REST.offset &&
    Math.hypot(velocity.x, velocity.y) < REST.speed
  );
}

type Motion =
  | {
      readonly kind: "in";
      readonly from: Point;
      readonly start: number;
      readonly over: number;
    }
  | {
      readonly kind: "out";
      sway: Sway;
      last: number;
    };

/** "on" snapped mid-drag, "off" carried freely, `undefined` not carried. */
type Snap = "on" | "off" | undefined;

function snapOf(element: HTMLElement): Snap {
  if (element.dataset.dragging === undefined) return undefined;
  return element.dataset.anchored === undefined ? "off" : "on";
}

export function useSnapGlide(own: RefObject<HTMLElement | null>): void {
  const before = useRef<
    | (Pick<Edges, "right" | "bottom"> & {
        readonly element: HTMLElement;
        readonly snap: Snap;
      })
    | undefined
  >(undefined);
  const motion = useRef<Motion | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);

  /** In `right`/`bottom` terms, from its place now. */
  const current = (now: number): Point => {
    const each = motion.current;
    if (each === undefined) return { x: 0, y: 0 };
    if (each.kind === "out") return each.sway.offset;
    const left = 1 - easeOutCubic((now - each.start) / each.over);
    return { x: each.from.x * left, y: each.from.y * left };
  };

  const draw = (element: HTMLElement, offset: Point) => {
    // `right` grows leftwards and `bottom` upwards: the box drawn `offset`
    // further along them is moved the other way on screen.
    element.style.transform =
      offset.x === 0 && offset.y === 0
        ? ""
        : `translate(${String(-offset.x)}px, ${String(-offset.y)}px)`;
  };

  const stop = (element: HTMLElement | undefined) => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    motion.current = undefined;
    if (element) {
      draw(element, { x: 0, y: 0 });
      delete element.dataset.snapping;
    }
  };

  const tick = (element: HTMLElement) => (now: number) => {
    const each = motion.current;
    if (each === undefined) return;
    if (each.kind === "in") {
      if (now - each.start >= each.over) {
        stop(element);
        return;
      }
      draw(element, current(now));
    } else {
      each.sway = springStep(each.sway, (now - each.last) / 1000);
      each.last = now;
      if (springAtRest(each.sway)) {
        stop(element);
        return;
      }
      draw(element, each.sway.offset);
    }
    frame.current = requestAnimationFrame(tick(element));
  };

  useLayoutEffect(() => {
    const element = own.current;
    const previous = before.current;
    if (!element) {
      before.current = undefined;
      stop(undefined);
      return;
    }
    const right = parseFloat(element.style.right) || 0;
    const bottom = parseFloat(element.style.bottom) || 0;
    const snap = snapOf(element);
    before.current = { element, right, bottom, snap };
    if (
      previous === undefined ||
      previous.element !== element ||
      snap === undefined ||
      previous.snap === undefined ||
      previous.snap === snap ||
      reducedMotion()
    ) {
      return;
    }
    const over = motionMs("--motion-base");
    if (snap === "on" && over === 0) {
      stop(element);
      return;
    }
    const now = performance.now();
    const was = current(now);
    const from = {
      x: was.x + previous.right - right,
      y: was.y + previous.bottom - bottom,
    };
    motion.current =
      snap === "on"
        ? { kind: "in", from, start: now, over }
        : {
            kind: "out",
            sway: { offset: from, velocity: { x: 0, y: 0 } },
            last: now,
          };
    element.dataset.snapping = snap === "on" ? "in" : "out";
    draw(element, from);
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(tick(element));
  });

  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [],
  );
}
