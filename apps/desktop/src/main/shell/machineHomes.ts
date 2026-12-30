/**
 * Where home is on each machine a Workspace is open on, for the way a row
 * writes its path (`WorkspaceWire.displayRoot`).
 */

import { machineIdOf, type MachineId } from "../../model/machineId.js";
import { homedir } from "node:os";
import { THIS_MACHINE } from "../../model/machineId.js";
import type { WorkspaceLocation } from "../../model/location.js";
import { runtimeFor } from "../runtime/registry.js";

export interface MachineHomesPorts {
	readonly machines: () => readonly MachineId[];
	readonly learned: () => void;
}

export class MachineHomes {
	readonly #ports: MachineHomesPorts;
	/**
	 * Each machine's home directory, as that machine has answered it.
	 *
	 * It is a cache because `Runtime.home()` is a round trip on a host and the
	 * projection is synchronous and runs on every change. Until a host has
	 * answered, the row shows its true path.
	 *
	 * It is not the runtime's own answer kept twice: a runtime forgets what its
	 * machine said when it connects again, and goes with its machine's last
	 * Workspace, while a row of a host that is away keeps the path it had.
	 */
	readonly #homes = new Map<MachineId, string>([[THIS_MACHINE, homedir()]]);
	/** Hosts already being asked, so one slow answer is not asked for twice. */
	readonly #asked = new Set<MachineId>();
	readonly homeOf = (location: WorkspaceLocation): string | undefined => {
		const machine = machineIdOf(location);
		const known = this.#homes.get(machine);
		if (known !== undefined) return known;
		this.#learn(machine, location);
		return undefined;
	};

	constructor(ports: MachineHomesPorts) {
		this.#ports = ports;
	}

	/**
	 * A failure is not raised: a host that is unreachable is being reported by
	 * everything that actually needs it, and the row shows the path it already
	 * had.
	 */
	#learn(machine: MachineId, location: WorkspaceLocation): void {
		if (this.#asked.has(machine)) return;
		// Its first Workspace opens it, or could not: this asks nothing of it.
		if (!this.#ports.machines().includes(machine)) return;
		this.#asked.add(machine);
		void runtimeFor(location)
			.home()
			.then((home) => {
				this.#homes.set(machine, home);
				this.#ports.learned();
			})
			.catch(() => {
				this.#asked.delete(machine);
			});
	}
}
