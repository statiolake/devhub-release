/**
 * Whether the person asked the OS for less motion (Reduce Motion), for script
 * that moves a thing itself: it then puts the thing at its end at once. What a
 * stylesheet draws does not come here (`styles/tokens.css`).
 */

export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

export function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia(REDUCED_MOTION).matches;
}
