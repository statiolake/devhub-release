/**
 * Going to a node of the diagram from a control that names it
 * (`docs/orchestrator.md`, "Going to a node").
 *
 * What glides is the real `scrollTop`/`scrollLeft`, set every frame and landing
 * on the target exactly, so everything that reads the scroll (the off-screen
 * marks) follows it.
 *
 * One glide per pane at a time: a second jump takes over from wherever the
 * first has the scroll.
 */

import { clamp } from "../../model/clamp";
import { furthestLeft, furthestTop } from "../scrollRoom";
import { ownBox } from "../cssZoom";
import { liesWithin, type Edges } from "../../model/geometry";
import { motionCurve, motionMs, STILL_PX } from "../motion";
import { reducedMotion } from "../reducedMotion";
import { PERSON_ACTS } from "../personActs";

/** The shortest is `--motion-slow`. */
const REVEAL_MAX_MS = 480;

/** Never long enough to wait on. */
export function revealMs(distance: number): number {
  return Math.min(REVEAL_MAX_MS, motionMs("--motion-slow") + distance / 8);
}

/** The animation whose end ends the beat, in both motions (planGraph.css). */
export const ARRIVE_ANIMATION = "orchestrator-node-arrive-light";

export function shownBox(pane: HTMLElement): Edges {
  const { left, top } = ownBox(pane);
  return {
    left,
    top,
    right: left + pane.clientWidth,
    bottom: top + pane.clientHeight,
  };
}

interface Scroll {
  readonly left: number;
  readonly top: number;
}

/** Undefined: it is wholly shown. */
function targetOf(pane: HTMLElement, node: HTMLElement): Scroll | undefined {
  const shown = shownBox(pane);
  const rect = ownBox(node);
  if (liesWithin(rect, shown)) return undefined;
  return {
    left: clamp(
      pane.scrollLeft +
        (rect.left + rect.right) / 2 -
        (shown.left + shown.right) / 2,
      0,
      furthestLeft(pane),
    ),
    top: clamp(
      pane.scrollTop +
        (rect.top + rect.bottom) / 2 -
        (shown.top + shown.bottom) / 2,
      0,
      furthestTop(pane),
    ),
  };
}

/** What lets go of the glide running in each pane. */
const running = new WeakMap<HTMLElement, () => void>();

function beat(node: HTMLElement) {
  node.removeAttribute("data-beat");
  // Read the layout so the removal is seen and the animation starts again.
  void node.offsetWidth;
  node.setAttribute("data-beat", "");
  const end = (event: AnimationEvent) => {
    if (event.target !== node || event.animationName !== ARRIVE_ANIMATION)
      return;
    node.removeEventListener("animationend", end);
    node.removeAttribute("data-beat");
  };
  node.addEventListener("animationend", end);
}

export function revealNode(pane: HTMLElement, node: HTMLElement): void {
  running.get(pane)?.();
  node.focus({ preventScroll: true });
  const target = targetOf(pane, node);
  const from: Scroll = { left: pane.scrollLeft, top: pane.scrollTop };
  const distance =
    target === undefined
      ? 0
      : Math.hypot(target.left - from.left, target.top - from.top);
  if (target === undefined || distance < STILL_PX || reducedMotion()) {
    if (target !== undefined) {
      pane.scrollLeft = target.left;
      pane.scrollTop = target.top;
    }
    beat(node);
    return;
  }
  const duration = revealMs(distance);
  const eased = motionCurve("--ease-standard");
  let start: number | undefined;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const type of PERSON_ACTS) pane.removeEventListener(type, stop);
    running.delete(pane);
  };
  const step = (now: number) => {
    start ??= now;
    const t = Math.min((now - start) / duration, 1);
    if (t >= 1) {
      pane.scrollLeft = target.left;
      pane.scrollTop = target.top;
      stop();
      beat(node);
      return;
    }
    const at = eased(t);
    pane.scrollLeft = from.left + (target.left - from.left) * at;
    pane.scrollTop = from.top + (target.top - from.top) * at;
    frame = requestAnimationFrame(step);
  };
  for (const type of PERSON_ACTS)
    pane.addEventListener(type, stop, { passive: true });
  running.set(pane, stop);
  frame = requestAnimationFrame(step);
}
