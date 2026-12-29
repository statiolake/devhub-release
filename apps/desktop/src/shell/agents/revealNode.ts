/**
 * Going to a node of the diagram from a control that names it — a count in
 * the header, an "↓ N more needs answer" mark at an edge — so the person sees
 * where they were taken and which card it is (`docs/orchestrator.md`, "The
 * screen"; `docs/motion.md`):
 *
 * 1. **The keys go on it**, at once: input never waits for a motion.
 * 2. **The diagram's scroll box glides to it** when it is not wholly shown
 *    under the counts bar: its middle is brought to the middle of what the
 *    pane shows there, as near as the scroll range allows, over
 *    `revealMs(distance)` on `--ease-standard` (a thing moving from one
 *    place to another). It is the real `scrollTop`/`scrollLeft`, set every
 *    frame and landing on the target exactly, so everything that reads the
 *    scroll (the off-screen marks) follows it. A wheel, a press or a key in
 *    the pane lets go of it where it is: the person's own scroll wins.
 * 3. **On arrival it beats once**: `data-beat` on the node, which
 *    `planGraph.css` draws as one pulse, well past the answer's ripple,
 *    and a brief accent edge and glow; the attribute goes when that ends,
 *    so the next arrival beats again.
 *
 * Under Reduce Motion the scroll lands at once and the beat is the edge and
 * the glow alone, with no scale — the same attribute, the same ending.
 *
 * One glide per pane at a time: a second jump takes over from wherever the
 * first has the scroll.
 */

import { clamp } from "../../model/clamp";
import { furthestLeft, furthestTop } from "../scrollRoom";
import { ownBox } from "../cssZoom";
import { liesWithin } from "../../model/geometry";
import { cubicBezier } from "../window/paneMotion";
import { STILL_PX } from "../motion";
import { reducedMotion } from "../reducedMotion";
import { PERSON_ACTS } from "../personActs";

/** `--ease-standard`. */
export const REVEAL_EASING_POINTS = [0.2, 0, 0, 1] as const;
export const REVEAL_EASING = cubicBezier(...REVEAL_EASING_POINTS);

/** The shortest glide, `--motion-slow`, and the longest. */
export const REVEAL_MIN_MS = 240;
const REVEAL_MAX_MS = 480;

/**
 * How long the glide over `distance` px takes: a hop is quick, a long pan
 * a little longer, never long enough to wait on.
 */
export function revealMs(distance: number): number {
  return Math.min(REVEAL_MAX_MS, REVEAL_MIN_MS + distance / 8);
}

/** The animation whose end ends the beat, in both motions (planGraph.css). */
export const ARRIVE_ANIMATION = "orchestrator-node-arrive-light";

/** What the pane shows, in its own pixels: the counts bar lies over it and takes no band from it (`GraphSummary`). */
export function shownBox(pane: HTMLElement): {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
} {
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

/** Where the scroll box puts `node` in the middle of what it shows. */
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

/** The glide running in each pane, to let go of. */
const running = new WeakMap<HTMLElement, () => void>();

/** The node beats once: set anew, so a beat running starts over. */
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

/** Puts the keys on `node`, brings it into view in `pane`, and beats it. */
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
    const at = REVEAL_EASING(t);
    pane.scrollLeft = from.left + (target.left - from.left) * at;
    pane.scrollTop = from.top + (target.top - from.top) * at;
    frame = requestAnimationFrame(step);
  };
  for (const type of PERSON_ACTS)
    pane.addEventListener(type, stop, { passive: true });
  running.set(pane, stop);
  frame = requestAnimationFrame(step);
}
