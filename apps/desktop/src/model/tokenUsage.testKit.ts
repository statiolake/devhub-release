/** A whole one of what `model/tokenUsage.ts` declares, for the tests that make them. */

import type { ApiCredit } from "./tokenUsage.js";

/** A whole `ApiCredit`: a test names what its case is about. */
export const anApiCredit = (over: Partial<ApiCredit> = {}): ApiCredit => ({
  from: 0,
  spendUsd: 12.5,
  countedUsd: 0,
  limitUsd: 10,
  remainingUsd: 10,
  ...over,
});
