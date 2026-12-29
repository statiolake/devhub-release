/**
 * How much picture data one message to an Agent may carry, whoever writes it.
 */

import { megabytes } from "./amounts.js";

/**
 * The pictures of one message, together, in bytes as they are attached. It may
 * be more than the smallest request a receiver takes (Amazon Bedrock's 20 MB,
 * with the pictures in it as base64, a third larger), because the CLI makes a
 * large picture smaller before it asks: Claude Code each to at most 2,000 px a
 * side (some models more) and 3.75 MB, Codex to 2,048 px a side at its usual
 * detail. Many pictures that are each under that go as they are, and together
 * may still be too much for some receivers: its refusal is then shown in the
 * conversation, in its own words.
 */
export const MESSAGE_PICTURES_BYTES = 25 * 1024 * 1024;

/** The limit, as whoever attaches is told it. */
export const MESSAGE_PICTURES_LIMIT = `1 通でエージェントに送れる画像は合わせて ${megabytes(MESSAGE_PICTURES_BYTES)} まで`;

/**
 * Which of a message's pictures, by their places, do not go in it: taken in
 * order, each that would pass the limit with those before it that do.
 */
export function picturesNotFitting(
  sizes: readonly number[],
): ReadonlySet<number> {
  const over = new Set<number>();
  let total = 0;
  sizes.forEach((size, at) => {
    if (total + size > MESSAGE_PICTURES_BYTES) over.add(at);
    else total += size;
  });
  return over;
}
