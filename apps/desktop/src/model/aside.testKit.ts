/** A whole one of what `model/aside.ts` declares, for the tests that make them. */

import type { Aside } from "./aside.js";

/** A whole `Aside`: a test names what its case is about. */
export const anAside = (over: Partial<Aside> = {}): Aside => ({
  id: "aside-1",
  question: "Which file?",
  by: undefined,
  at: 1,
  outcome: undefined,
  ...over,
});
