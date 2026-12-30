/**
 * How others hear that a machine started answering again, or stopped: above all
 * the work its absence postponed, such as the sweep of the sessions DevHub owns
 * there.
 *
 * Module-level, as the runtimes are: there is one machine per id, and a
 * listener on a second emitter would hear half the facts.
 */

import type { MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import { failureStack } from "../../model/failure.js";

type Listener = (machine: MachineId) => void;

const listeners = new Listeners<Listener>();
const silences = new Listeners<Listener>();

export function onRuntimeConnected(listener: Listener): () => void {
	return listeners.add(listener);
}

/**
 * Called on the transition only, never on every successful command: a listener
 * that sweeps on it would sweep once per exec.
 */
export function runtimeConnected(machine: MachineId): void {
	tell(listeners, machine, "came back");
}

/**
 * A machine stopped answering, answers again, or its silence is now about
 * something else (`Runtime.silence`).
 */
export function onMachineSilenceChanged(listener: Listener): () => void {
	return silences.add(listener);
}

export function machineSilenceChanged(machine: MachineId): void {
	tell(silences, machine, "moved in its silence");
}

function tell(
	hearing: Listeners<Listener>,
	machine: MachineId,
	what: string,
): void {
	hearing.tellAll((error) => {
		console.error(
			`[devhub] ${machine} ${what} and a listener threw`,
			failureStack(error),
		);
	}, machine);
}
