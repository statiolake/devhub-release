/**
 * Named wrong turns (`docs/orchestrator.md`, "Named wrong turns"): the
 * tempting wrong move offered explicitly, by name, as a choice of its own —
 * a *decoy* — and answered with guidance that corrects the misunderstanding
 * behind it. Nothing is carried out. A decoy is listed with the right
 * choices (in `--help`, the charter, the verdict table), its answer is a
 * refusal with the right move in it, logged (`decoy <name>`), and repeated
 * choices of the same decoy by the same role are counted (`DecoyCounts`),
 * as a sign the instructions need work.
 *
 * One place: each decoy's card is in `ruleCards.ts` (its trigger, who is
 * tempted, the right move), its answer an injected text (`decoy_<name>`),
 * overridable as the others are (`[orchestrator.texts]`).
 *
 * Pure.
 */

import { injected } from "./injectedTexts.js";
import { DECOY_NAMES, DECOYS, type DecoyName } from "./ruleCards.js";

export function isDecoyName(value: string): value is DecoyName {
  return (DECOY_NAMES as readonly string[]).includes(value);
}

/** A decoy's answer, its placeholders filled. */
export function decoyAnswer(
  name: DecoyName,
  values: Readonly<Record<string, string>> = {},
): string {
  return injected(DECOYS[name].text, values);
}

/** How often each decoy was chosen, by the role that chose it. */
export type DecoyCounts = Readonly<Record<string, number>>;

/** The key a decoy's count is kept under: `screen_incomplete by handler`. */
export function decoyKey(name: DecoyName, role: string): string {
  return `${name} by ${role}`;
}

/** `counts` with one more choice of `name` by `role`. */
export function countDecoy(
  counts: DecoyCounts,
  name: DecoyName,
  role: string,
): DecoyCounts {
  const key = decoyKey(name, role);
  return { ...counts, [key]: (counts[key] ?? 0) + 1 };
}
