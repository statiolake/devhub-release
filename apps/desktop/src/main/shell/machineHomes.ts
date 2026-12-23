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
	/** The machines a Workspace is open on now. */
	readonly machines: () => readonly MachineId[];
	/** A home is known that was not: the rows are drawn with it. */
	readonly learned: () => void;
}

export class MachineHomes {
	readonly #ports: MachineHomesPorts;
	/**
	 * Each machine's home directory, as that machine has answered it.
	 *
	 * The projection needs it to write a row's path the way a person writes it
	 * (`WorkspaceWire.displayRoot`), and only main can ask: a home is a fact
	 * about a machine, and a Workspace on a NAS is under *its* `$HOME`, which
	 * this Mac's has no prefix in common with.
	 *
	 * It is a cache and not a lookup because `Runtime.home()` is a round trip on
	 * a host and the projection is synchronous and runs on every change. This
	 * machine is in it from the start — `homedir()` costs nothing and is never
	 * wrong — and a host is filled in the first time an open Workspace on it is
	 * projected, with a republish when the answer lands. Until then the row
	 * shows its true path, which is never a lie, only longer.
	 *
	 * It is not the runtime's own answer kept twice: a runtime forgets what its
	 * machine said when it connects again, and goes with its machine's last
	 * Workspace, while a row of a host that is away keeps the path it had.
	 */
	readonly #homes = new Map<MachineId, string>([[THIS_MACHINE, homedir()]]);
	/** Hosts already being asked, so one slow answer is not asked for twice. */
	readonly #asked = new Set<MachineId>();
	/** Home on the machine of `location`, once that machine has said it (`HomeOf`). */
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
	 * Ask a machine where its home is, once, and republish when it says.
	 *
	 * A failure is not raised. Nothing is broken if this never answers — the row
	 * shows the path it already had — and a host that is unreachable is being
	 * reported by everything that actually needs it: the Agents on it, the git
	 * poll, the terminal. A second toast about the shape of a path would be
	 * noise about the one thing here that does not matter.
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
				// Ask again next time this machine is reachable.
				this.#asked.delete(machine);
			});
	}
}
