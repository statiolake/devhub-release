/** Whether `animation` never ends (a spinner): it is no arrival or leaving. */
export function isEndless(animation: Animation): boolean {
  return animation.effect?.getComputedTiming().iterations === Infinity;
}

/**
 * What turns for ever in a part of the window that is hidden stands still
 * until it is shown: a region (`window/Region.tsx`), an extension's web frame
 * (`frameParts/parts.ts`).
 *
 * A hidden region is skipped (`content-visibility: hidden`, `document.css`),
 * and what is skipped has its style no longer worked out, so no rule can
 * stop what was already turning in it: a spinner shown when the region was
 * hidden (a terminal still connecting, a working Agent's mark in another
 * Workspace's tabs) kept the document drawing a frame at every refresh of
 * the screen, its own and every other's work, for as long as the window was
 * open, while nothing of it was seen. So each animation that repeats without
 * end is held at a rate of zero while it is hidden, and set going again when
 * it is shown. One that ends ends by itself and is left alone: what waits
 * for its end (a glide, a leaving) still sees it end. A rate, not
 * `pause()`: a paused CSS animation stops following its
 * `animation-play-state` (a button's spinner turns only while it is busy).
 */
export function holdStill(root: HTMLElement): () => void {
  if (typeof root.getAnimations !== "function") return () => undefined;
  const held = root
    .getAnimations({ subtree: true })
    .filter((animation) => animation.playbackRate !== 0 && isEndless(animation))
    .map((animation) => ({ animation, rate: animation.playbackRate }));
  for (const { animation } of held) animation.playbackRate = 0;
  return () => {
    for (const { animation, rate } of held) animation.playbackRate = rate;
  };
}
