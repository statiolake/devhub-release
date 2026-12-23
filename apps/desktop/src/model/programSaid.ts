/**
 * What a program, a vendor's service or a web page said, as a sentence of
 * DevHub's quotes it: without what is shaped as a secret, trimmed.
 *
 * A sentence of DevHub's own loses only what can be nothing but a credential
 * (`scrubCredentials`), never what is a guess (`secretShapes.ts`): the name of a key and the word after it may be all it
 * has to say. So another's words are scrubbed here, before they are put in
 * (`refusal.guard.test.ts` looks for those that are not).
 */

import { saidWhy } from "./saidWhy.js";
import { scrubCredentials, scrubSecrets } from "./secretShapes.js";

export function programSaid(words: string): string {
  return scrubSecrets(words.trim());
}

/** The one line of `output` that says why a program failed (`saidWhy`), to be quoted. */
export function programWhy(output: string): string {
  return programSaid(saidWhy(scrubCredentials(output)));
}
