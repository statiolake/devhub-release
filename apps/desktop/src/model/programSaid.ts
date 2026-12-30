/**
 * What a program, a vendor's service or a web page said, as a sentence of
 * DevHub's quotes it.
 *
 * It is scrubbed here, before it is put in: the sentence itself loses only what
 * can be nothing but a credential (`scrubCredentials`), since the name of a key
 * and the word after it may be all it has to say. `refusal.guard.test.ts` looks
 * for words that are put in unscrubbed.
 */

import { tailOf, cutTo, QUOTED_CHARS } from "./cutText.js";
import { saidWhy } from "./saidWhy.js";
import { scrubCredentials, scrubSecrets } from "./secretShapes.js";

export function programSaid(words: string): string {
  return scrubSecrets(words.trim());
}

/**
 * For what was read of a program and is not what it should be: no JSON, no
 * answer.
 */
export function quotedStart(output: string): string {
  return cutTo(programSaid(output), QUOTED_CHARS);
}

export function programJson(who: string, output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    throw new Error(
      `${who} wrote something that is not JSON: ${quotedStart(output)}`,
    );
  }
}

/**
 * How much is kept of a stderr that is read for the one line that says why its
 * program failed (`programWhy`). That line may be the first of a long trace,
 * or come after all that a login shell wrote: room for both.
 */
export const STDERR_KEPT = 64 * 1024;

/** How much of the end is kept of one that is followed, and may be shown whole. */
const STDERR_END = 8 * 1024;

export function stderrEnd(kept: string, chunk: string): string {
  return tailOf(kept + chunk, STDERR_END);
}

export function programWhy(output: string | Uint8Array): string {
  const text =
    typeof output === "string" ? output : new TextDecoder().decode(output);
  return programSaid(saidWhy(scrubCredentials(text)));
}
