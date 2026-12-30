import { translation } from "../glide";
import { STILL_PX } from "../motion";
import { reducedMotion } from "../reducedMotion";
import { PANE_MS, POINT_TO_POINT_POINTS } from "../window/paneMotion";

export const FOLLOW_GLIDE_MS = PANE_MS.structural;
export const FOLLOW_GLIDE_EASING = `cubic-bezier(${POINT_TO_POINT_POINTS.join(", ")})`;

export interface FollowGlide {
  /**
   * The scroller has just been moved `by` px down (negative: up): draw the
   * content where it was seen, and let it go to its place.
   */
  readonly follow: (by: number) => void;
  /** End any glide now, on the layout (the view jumped, or was set aside). */
  readonly finish: () => void;
}

/** A glide for `content`, the transcript inside its clipping box. */
export function followGlide(content: HTMLElement): FollowGlide {
  let running: Animation | undefined;
  const finish = () => {
    running?.finish();
    running = undefined;
  };
  const follow = (by: number) => {
    if (Math.abs(by) <= STILL_PX) return;
    if (reducedMotion() || typeof content.animate !== "function") {
      finish();
      return;
    }
    const from = (running ? translation(content).y : 0) + by;
    running?.cancel();
    running = undefined;
    if (Math.abs(from) < STILL_PX) return;
    const glide = content.animate(
      [{ transform: `translateY(${String(from)}px)` }, { transform: "none" }],
      { duration: FOLLOW_GLIDE_MS, easing: FOLLOW_GLIDE_EASING },
    );
    running = glide;
    glide.onfinish = () => {
      if (running === glide) running = undefined;
    };
  };
  return { follow, finish };
}
