/** What a failure comes from. */

import { isRecord } from "./record.js";

/** How many causes are followed: more is a cycle. */
const MOST = 8;

/** `failure`, then its cause, that one's cause, and so on. */
export function causesOf(failure: unknown): readonly unknown[] {
  const causes = [failure];
  let at = failure;
  while (causes.length < MOST && isRecord(at) && at["cause"] !== undefined) {
    at = at["cause"];
    causes.push(at);
  }
  return causes;
}
