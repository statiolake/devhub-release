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
 *    `orchestrator.css` draws as one pulse, well past the answer's ripple,
 *    and a brief accent edge and glow; the attribute goes when that ends,
 *    so the next arrival beats again.
 *
 * Under Reduce Motion the scroll lands at once and the beat is the edge and
 * the glow alone, with no scale — the same attribute, the same ending.
 *
 * One glide per pane at a time: a second jump takes over from wherever the
 * first has the scroll.
 */

import { cubicBezier } from "../grid/paneMotion";
import { reducedMotion } from "./navStack";

/** `--ease-standard`, as `tokens.css` writes it. */
export const REVEAL_EASING = cubicBezier(0.2, 0, 0, 1);

/** The shortest glide, `--motion-slow`, and the longest. */
const REVEAL_MIN_MS = 240;
const REVEAL_MAX_MS = 480;

/**
 * How long the glide over `distance` px takes: a hop is quick, a long pan
 * a little longer, never long enough to wait on.
 */
export function revealMs(distance: number): number {
  return Math.min(REVEAL_MAX_MS, REVEAL_MIN_MS + distance / 8);
}

/** The animation whose end ends the beat, in both motions (orchestrator.css). */
export const ARRIVE_ANIMATION = "orchestrator-node-arrive-light";

/** Closer than this is already there: sub-pixel rounding, not a move. */
const STILL_PX = 0.5;

/**
 * Where what the pane shows begins: under the counts bar, which is sticky
 * over its top (`GraphSummary`), so what the bar covers is not shown.
 */
export function barFoot(pane: HTMLElement): number {
  const top = pane.getBoundingClientRect().top;
  const bar = pane.querySelector<HTMLElement>(":scope > .orchestrator-summary");
  return bar ? Math.max(top, bar.getBoundingClientRect().bottom) : top;
}

interface Scroll {
  readonly left: number;
  readonly top: number;
}

/** Where the scroll box puts `node` in the middle of what it shows. */
function targetOf(pane: HTMLElement, node: HTMLElement): Scroll | undefined {
  const box = pane.getBoundingClientRect();
  const shown = {
    left: box.left,
    top: barFoot(pane),
    right: box.left + pane.clientWidth,
    bottom: box.top + pane.clientHeight,
  };
  const rect = node.getBoundingClientRect();
  if (
    rect.left >= shown.left &&
    rect.right <= shown.right &&
    rect.top >= shown.top &&
    rect.bottom <= shown.bottom
  )
    return undefined;
  const clamp = (value: number, max: number) =>
    Math.min(Math.max(value, 0), Math.max(max, 0));
  return {
    left: clamp(
      pane.scrollLeft +
        (rect.left + rect.right) / 2 -
        (shown.left + shown.right) / 2,
      pane.scrollWidth - pane.clientWidth,
    ),
    top: clamp(
      pane.scrollTop +
        (rect.top + rect.bottom) / 2 -
        (shown.top + shown.bottom) / 2,
      pane.scrollHeight - pane.clientHeight,
    ),
  };
}

/** The glide running in each pane, to let go of. */
const running = new WeakMap<HTMLElement, () => void>();

/** What in the pane is the person's own scroll, or a press that takes over. */
const TAKE_OVER = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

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
    for (const type of TAKE_OVER) pane.removeEventListener(type, stop);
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
  for (const type of TAKE_OVER)
    pane.addEventListener(type, stop, { passive: true });
  running.set(pane, stop);
  frame = requestAnimationFrame(step);
}
