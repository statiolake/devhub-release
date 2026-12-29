/**
 * Wheel sequences as a Mac's trackpad sends them, for the frame
 * simulations of the surfaces that share `wheelMomentum.ts` (tmux's
 * `grid/wheelLines.test.ts`).
 * Each event is `[px, at]` (down positive, ms). What is uneven in one is the
 * caller's to draw (`seeded`, `model/random.testKit.ts`): Node loads this file
 * as it is, for `test/app/terminal-scroll.mjs`.
 */

export type WheelEvent = readonly [px: number, at: number];

/**
 * The old landing tests' swipe (`wheelLines.test.ts`): a finger's eight
 * frames, a lift of 100 ms, and a momentum whose events come 8–38 ms
 * apart, each ×0.93 a frame of the last, down to a quarter of a pixel.
 */
export function oldSwipe(scale: number, random: () => number): WheelEvent[] {
  const events: [number, number][] = [];
  let t = 0;
  for (const d of [3, 8, 14, 20, 26, 30, 32, 30]) {
    events.push([d * scale, t]);
    t += 16;
  }
  t += 84;
  for (let d = 30 * scale; d >= 0.25; ) {
    events.push([d, t]);
    const dt = 8 + Math.floor(random() * 30);
    d *= 0.93 ** (dt / 16);
    t += dt;
  }
  return events;
}

/**
 * A flick as recorded on a Mac (`devhub.wheelLog`): a finger speeding up
 * over `finger` frames to `peak` px/ms, the lift (`lift` ms to the first
 * momentum event), then the momentum: events a frame apart (16–17 ms, a
 * frame dropped now and then), each the pixels the decaying speed
 * (`v · e^(−t/τ)`, τ ≈ 220 ms: ×0.93 a frame) moved since the last, until
 * under a sixth of a pixel. `dir` −1 scrolls up.
 */
export function macFlick(
  random: () => number,
  options: {
    peak?: number;
    tau?: number;
    lift?: number;
    finger?: number;
    dir?: number;
    start?: number;
  } = {},
): WheelEvent[] {
  const {
    peak = 3,
    tau = 220,
    lift = 33,
    finger = 8,
    dir = 1,
    start = 0,
  } = options;
  const events: [number, number][] = [];
  let t = start;
  for (let i = 1; i <= finger; i += 1) {
    events.push([dir * peak * 16 * (i / finger), t]);
    t += 16;
  }
  t += lift - 16;
  let v = peak;
  for (;;) {
    const dt = random() < 0.1 ? 33 : 16 + Math.floor(random() * 2);
    const px = v * dt;
    if (px < 0.16) break;
    events.push([dir * px, t]);
    t += dt;
    v *= Math.exp(-dt / tau);
  }
  return events;
}

/** A mouse wheel's notches: `n` of `px`, `gap` ms apart. */
export function notches(
  n: number,
  px: number,
  gap: number,
  start = 0,
): WheelEvent[] {
  return Array.from({ length: n }, (_, i) => [px, start + i * gap] as const);
}
