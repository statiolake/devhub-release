/**
 * When a machine started answering again, and when it stops.
 *
 * A runtime already knows this: it is the moment `reading().connected` goes
 * from false to true. This is how others hear it. The work that
 * needs to hear it is the work a machine being *away* postponed — a sweep of
 * the sessions DevHub owns over there, most of all, because a machine that
 * was unreachable at startup is a machine nothing would otherwise ask again
 * until the next launch.
 *
 * It is a module-level emitter for the same reason the runtimes themselves
 * are module-level: there is one machine per id, so there is one stream of
 * facts about it, and a listener registered against a second emitter would
 * hear half of them. Listeners are told the machine and nothing else — what
 * to do about it is the listener's, and a listener that throws must not stop
 * the next one hearing about the same machine.
 */

import type { MachineId } from "../../model/machineId.js";
import { Listeners } from "../../model/listeners.js";
import { failureStack } from "../../model/failure.js";

type Listener = (machine: MachineId) => void;

const listeners = new Listeners<Listener>();
const silences = new Listeners<Listener>();

/** Hear about every machine that comes back. Returns the way to stop. */
export function onRuntimeConnected(listener: Listener): () => void {
	return listeners.add(listener);
}

/**
 * Say that a machine is answering again.
 *
 * Called by a runtime on the transition only, never on every successful
 * command: "still connected" is not news, and a listener that swept on it
 * would sweep once per exec.
 */
export function runtimeConnected(machine: MachineId): void {
	tell(listeners, machine, "came back");
}

/**
 * Hear about every machine that stops answering, answers again, or whose
 * silence is now about something else (`Runtime.silence`). Returns the way to
 * stop.
 */
export function onMachineSilenceChanged(listener: Listener): () => void {
	return silences.add(listener);
}

/** Say that `Runtime.silence` of a machine is not what it was. */
export function machineSilenceChanged(machine: MachineId): void {
	tell(silences, machine, "moved in its silence");
}

function tell(
	hearing: Listeners<Listener>,
	machine: MachineId,
	what: string,
): void {
	hearing.each((listener) => {
		try {
			listener(machine);
		} catch (error: unknown) {
			console.error(
				`[devhub] ${machine} ${what} and a listener threw`,
				failureStack(error),
			);
		}
	});
}
