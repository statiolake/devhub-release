/**
 * Who is on a machine without a Workspace of theirs open there: a folder
 * being opened, a closed Agent brought back, a sweep. An open Workspace holds
 * its machine by being open (`workspaceMachines`); everybody else says so
 * here, and a machine neither holds is let go of (`MachineReach.releaseIdle`).
 */

import type { MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";

/** How many hold each machine. */
const holds = new Map<MachineId, number>();
const unheld = new Listeners<() => void>();

/** Hold `machine` until the function given back is called; again, that does nothing. */
export function holdMachine(machine: MachineId): () => void {
	holds.set(machine, (holds.get(machine) ?? 0) + 1);
	let held = true;
	return () => {
		if (!held) return;
		held = false;
		const left = (holds.get(machine) ?? 1) - 1;
		if (left > 0) {
			holds.set(machine, left);
			return;
		}
		holds.delete(machine);
		unheld.tell();
	};
}

/** `work` with `machine` held until it has ended. */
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

/** The machines held now. */
export function heldMachines(): readonly MachineId[] {
	return [...holds.keys()];
}

/** Hear that a machine is held by nobody here any more. Returns the way to stop. */
export function onMachineUnheld(listener: () => void): () => void {
	return unheld.add(listener);
}
