/** A whole one of what `model/plan.ts` declares, for the tests that make them. */

import type { Gate } from "./plan.js";

/** A whole `Gate`: a test names what its case is about. */
export const aGate = (over: Pick<Gate, "id"> & Partial<Gate>): Gate => ({
  conditions: [],
  by: { kind: "party", name: "upstream maintainer" },
  createdAt: 0,
  ...over,
});
