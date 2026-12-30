/**
 * Who is on a machine without a Workspace of theirs open there
 * (`docs/remote-ssh.md`). An open Workspace holds its machine by being open
 * (`workspaceMachines`); everybody else says so here, and a machine neither
 * holds is let go of (`MachineReach.releaseIdle`).
 */

import { HoldCounts } from "../holdCounts.js";
import type { MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";

const holds = new HoldCounts<MachineId>();
const unheld = new Listeners<() => void>();

/** Until the function given back is called; again, that does nothing. */
export function holdMachine(machine: MachineId): () => void {
	holds.hold(machine);
	let held = true;
	return () => {
		if (!held) return;
		held = false;
		if (holds.letGo(machine)) unheld.tell();
	};
}

export async function whileOnMachine<T>(
	machine: MachineId,
	work: () => Promise<T>,
): Promise<T> {
	const release = holdMachine(machine);
	try {
		return await work();
	} finally {
		release();
	}
}

export function heldMachines(): readonly MachineId[] {
	return holds.keys();
}

export function onMachineUnheld(listener: () => void): () => void {
	return unheld.add(listener);
}
