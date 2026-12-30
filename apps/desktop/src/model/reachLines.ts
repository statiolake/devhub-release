import type { UsedOfMachine } from "./facts.js";

/** What is used of a machine, for where words are all there is (a refusal). */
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
