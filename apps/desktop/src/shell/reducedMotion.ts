/**
 * Whether the person asked the OS for less motion (Reduce Motion), for script
 * that moves a thing itself: a glide, a scroll, a pane. It then puts the
 * thing at its end at once.
 *
 * What a stylesheet draws does not come here: the tokens take its distances,
 * its scales and the time of what travels to nothing in one place
 * (`styles/tokens.css`), and script that only waits such a motion out reads
 * the same tokens (`motion.tsx`).
 */

export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia(REDUCED_MOTION).matches;
}
