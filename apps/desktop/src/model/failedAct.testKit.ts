import type { FailedAct } from "./failedAct.js";
import type { FailureShown } from "./failedAct.js";

export const aFailureShown = (
  over: Partial<FailureShown> = {},
): FailureShown => ({
  act: "cleanup",
  reason: { message: "silent", shown: "手を付けていない" },
  tries: 2,
  since: 0,
  at: 0,
  next: 60_000,
  ...over,
});

export const aFailedAct = (over: Partial<FailedAct> = {}): FailedAct => ({
  act: "cleanup",
  reason: { message: "HTTP 502", shown: "502" },
  tries: 2,
  since: 0,
  at: 0,
  next: 0,
  ...over,
});
