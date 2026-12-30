/**
 * Named wrong turns, each a *decoy* (`docs/orchestrator.md`, "Named wrong
 * turns"): its card is in `ruleCards.ts`, its answer an injected text
 * (`decoy_<name>`).
 */

import { injected } from "./injectedTexts.js";
import { DECOYS, type DecoyName } from "./ruleCards.js";

export function decoyAnswer(
  name: DecoyName,
  values: Readonly<Record<string, string>> = {},
): string {
  return injected(DECOYS[name].text, values);
}

export type DecoyCounts = Readonly<Record<string, number>>;

/** `screen_incomplete by handler`. */
export function decoyKey(name: DecoyName, role: string): string {
  return `${name} by ${role}`;
}

export function countDecoy(
  counts: DecoyCounts,
  name: DecoyName,
  role: string,
): DecoyCounts {
  const key = decoyKey(name, role);
  return { ...counts, [key]: (counts[key] ?? 0) + 1 };
}
