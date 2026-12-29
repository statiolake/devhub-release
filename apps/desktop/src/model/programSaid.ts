/**
 * What a program, a vendor's service or a web page said, as a sentence of
 * DevHub's quotes it: without what is shaped as a secret, trimmed.
 *
 * A sentence of DevHub's own loses only what can be nothing but a credential
 * (`scrubCredentials`), never what is a guess (`secretShapes.ts`): the name of a key and the word after it may be all it
 * has to say. So another's words are scrubbed here, before they are put in
 * (`refusal.guard.test.ts` looks for those that are not).
 */

import { tailOf, cutTo } from "./cutText.js";
import { saidWhy } from "./saidWhy.js";
import { scrubCredentials, scrubSecrets } from "./secretShapes.js";

export function programSaid(words: string): string {
  return scrubSecrets(words.trim());
}

/** What was read of a program and is not what it should be (no JSON, no answer), as a refusal quotes it: its start. */
export function quotedStart(output: string): string {
  return cutTo(programSaid(output), 200);
}

/** What `who` wrote, read as JSON; what is not is refused with its start. */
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

/** The end of a program's stderr, with the `chunk` it wrote now. */
export function stderrEnd(kept: string, chunk: string): string {
  return tailOf(kept + chunk, STDERR_END);
}

/** The one line of `output` that says why a program failed (`saidWhy`), to be quoted. */
export function programWhy(output: string | Uint8Array): string {
  const text =
    typeof output === "string" ? output : new TextDecoder().decode(output);
  return programSaid(saidWhy(scrubCredentials(text)));
}
