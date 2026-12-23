/**
 * What is used of a machine (`ReachWire`), in lines.
 */

import type { ReachWire } from "../ipc/facts.js";

/** `reach` in lines, for where words are all there is (a refusal). */
export function reachLines({
  says,
  facts,
  besides,
}: ReachWire): readonly string[] {
  return [
    says,
    ...facts.map(
      ({ label, values, note }) =>
        `${label}${note === undefined ? "" : `（${note}）`}: ${values.join("、")}`,
    ),
    ...(besides === undefined ? [] : [besides]),
  ];
}
