import { isRecord } from "./record.js";

/** How many causes are followed: more is a cycle. */
const MOST = 8;

export function causesOf(failure: unknown): readonly unknown[] {
  const causes = [failure];
  let at = failure;
  while (causes.length < MOST && isRecord(at) && at["cause"] !== undefined) {
    at = at["cause"];
    causes.push(at);
  }
  return causes;
}
