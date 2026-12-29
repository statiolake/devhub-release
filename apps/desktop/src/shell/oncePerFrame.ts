/**
 * Work asked for many times before a frame is drawn and done once, in it.
 * What steps itself from frame to frame (a glide) is its own.
 */
export interface OncePerFrame {
  /** It is to be done in the next frame. */
  readonly ask: () => void;
  /** What was asked for and is not done yet is not to be. */
  readonly stop: () => void;
}

export function oncePerFrame(work: () => void): OncePerFrame {
  let frame: number | undefined;
  return {
    ask: () => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        work();
      });
    },
    stop: () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    },
  };
}
