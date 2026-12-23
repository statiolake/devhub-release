/**
 * What trust is given to, in a person's words, and which decision covers which place.
 */

import type { MachineId } from "./machineId.js";
import { isWithin } from "./pathWithin.js";
import type {
  TrustUnitWire,
  TrustGrantWire,
  MachineGrantWire,
} from "../ipc/trust.js";

/** What the question of trust is called, on its sheet and wherever it is pointed at. */
export const TRUST_HEADING = "信頼を確認";

/**
 * The parent grants that cover what is at `path` (real: symlinks resolved) on
 * `machine`, nearest first: everything at or under their folder, there alone.
 */
export function coveringParents(
  grants: readonly TrustGrantWire[],
  machine: MachineId,
  path: string,
): readonly (MachineGrantWire & { kind: "unit" })[] {
  return grants
    .filter((grant) => grant.kind === "unit")
    .filter(
      ({ unit }) =>
        unit.kind === "parent" &&
        unit.machine === machine &&
        isWithin(path, unit.path),
    )
    .sort((a, b) => unitPath(b.unit).length - unitPath(a.unit).length);
}

/** Where a unit is, for a person: a repository's main worktree, or the folder. */
export function unitPath(unit: TrustUnitWire): string {
  return unit.kind === "repository" ? unit.worktree : unit.path;
}
