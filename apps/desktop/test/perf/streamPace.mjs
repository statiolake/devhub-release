/**
 * How fast the stand-in CLIs of the load harness (`load.mjs`) stream, and how
 * long what each says is: one load whichever CLI it is.
 */
import { setTimeout as sleep } from "node:timers/promises";

/** Between two deltas, in milliseconds: about 50 a second, as the CLIs do. */
export const STEP = Number(process.env.FAKE_STEP_MS ?? "20");

/** A message of 60 words, `word(i)` each, in paragraphs of twelve: a piece every `STEP`. */
export async function* spoken(word) {
  for (let i = 0; i < 60; i++) {
    await sleep(STEP);
    yield `${word(i)}${i % 12 === 11 ? ".\n\n" : " "}`;
  }
}
