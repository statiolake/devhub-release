/**
 * What is used of a machine (`UsedOfMachine`), in lines.
 */

import type { UsedOfMachine } from "./facts.js";

/** `reach` in lines, for where words are all there is (a refusal). */
export function reachLines({
  says,
  facts,
  besides,
}: UsedOfMachine): readonly string[] {
  return [
    says,
    ...facts.map(
      ({ label, values, note }) =>
        `${label}${note === undefined ? "" : `（${note}）`}: ${values.join("、")}`,
    ),
    ...(besides === undefined ? [] : [besides]),
  ];
}
