import type { ApiCredit } from "./tokenUsage.js";

export const anApiCredit = (over: Partial<ApiCredit> = {}): ApiCredit => ({
  from: 0,
  spendUsd: 12.5,
  countedUsd: 0,
  limitUsd: 10,
  remainingUsd: 10,
  ...over,
});
