/**
 * Main's ear on each machine's PTYs: the machine's one PTY stream in the
 * pty host (`ptyHost/host.ts`, `watch-machine`), kept open while main
 * watches, telling main when a PTY's program ends, its title changes or it
 * rings. What a Workspace's layout needs to take a pane out the moment its
 * shell exits (`pane/treeLayout.ts`), with no reading on a timer.
 *
 * A stream ends with the machine's last PTY (its tmux session goes with its
 * last window), or with the host: the next `watch` opens it again, and a
 * spawn asks for one.
 */

import type { PtyId } from "../../model/ptyId.js";
import type { MachineId } from "../../model/machineId.js";
import { PTY_SESSION } from "../pty/tmux/names.js";
import type { MachinePtyEvent } from "../ptyHost/protocol.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import { controlArgv } from "./attachments.js";
import type { PtyPlan } from "./pty.js";
import type { TerminalSurfacesOptions } from "./surfaces.js";
import type { TerminalRuntimes } from "./terminalRuntimes.js";
import type { PaneTerminals } from "../shell/paneTerminals.js";

/** The machine's stream, as every view of its PTYs names it (`surfaces.ts`). */
export function machineStreamKey(machine: MachineId): string {
	return `${machine}\u0000${PTY_SESSION}`;
}

export interface MachineWatchOptions {
	readonly ptyHost: PtyHostClient;
	readonly runtimeFor: TerminalSurfacesOptions["runtimeFor"];
	/** The same, of a machine DevHub has not let go of (`TerminalRuntimes.built`). */
	readonly built: TerminalRuntimes["built"];
	readonly onEvent: (machine: MachineId, event: MachinePtyEvent) => void;
	/**
	 * The machine's tmux server died under its stream (said once, by the
	 * runtime, as a command that saw it would): every PTY on it is gone.
	 */
	readonly onServerLost: PaneTerminals["serverLost"];
	/** A stream's end that could not be read: said, never dropped. */
	readonly failed: (failure: unknown) => void;
}

export class MachineWatch {
	readonly #o: MachineWatchOptions;
	/** Each watched stream's slot on its machine (an SSH session on a host). */
	readonly #plans = new Map<string, PtyPlan>();
	readonly #machines = new Map<string, MachineId>();
	/** What each machine's stream has said last (`heard`), while it is up. */
	readonly #heard = new Map<MachineId, number>();
	#said = 0;
	/** The PTYs a watch was last asked for from (`listed`), by machine. */
	readonly #askedFor = new Map<MachineId, string>();

	constructor(options: MachineWatchOptions) {
		this.#o = options;
		options.ptyHost.onPtyEvent((stream, event) => {
			const machine = this.#machines.get(stream);
			if (machine === undefined) return;
			// Every word from an up stream is news; the first is that it is up.
			if (event.kind === "watching" || this.#heard.has(machine))
				this.#heard.set(machine, ++this.#said);
			if (event.kind === "watching") this.#askedFor.delete(machine);
			else options.onEvent(machine, event);
		});
		options.ptyHost.onMachineEnded((stream, reason) => {
			this.#plans.get(stream)?.ended();
			this.#plans.delete(stream);
			const machine = this.#machines.get(stream);
			if (machine === undefined) return;
			this.#heard.delete(machine);
			// Of a machine let go of, the end of its stream is that.
			void options
				.built(machine)
				?.then((runtime) => {
					if (runtime.server.streamLost(reason)) options.onServerLost(machine);
				})
				.catch(options.failed);
		});
	}

	/**
	 * What the machine's stream has said: a value that moves with every
	 * change it says on the machine's PTYs (one added, one that wrote, one
	 * that ended, a title), and none while main does not hear from it — not
	 * watched, not up yet, or ended. A listing taken while this was a value
	 * is the machine as it is for as long as the value stays.
	 */
	heard(machine: MachineId): number | undefined {
		return this.#heard.get(machine);
	}

	/**
	 * A listing found `ids` on the machine: its stream is watched, so that
	 * the next listings can be learned of rather than asked for. A watch that
	 * did not come up is asked again only once the machine's PTYs are others.
	 */
	listed(machine: MachineId, ids: readonly PtyId[]): void {
		if (ids.length === 0 || this.#plans.has(machineStreamKey(machine))) return;
		const these = [...ids].sort().join(" ");
		if (this.#askedFor.get(machine) === these) return;
		this.#askedFor.set(machine, these);
		this.watch(machine).catch(this.#o.failed);
	}

	/** Watch the machine's PTYs, if they are not watched now. */
	async watch(machine: MachineId): Promise<void> {
		const key = machineStreamKey(machine);
		if (this.#plans.has(key)) return;
		const runtime = await this.#o.runtimeFor(machine);
		if (this.#plans.has(key)) return;
		const client = runtime.streamClient();
		const plan = runtime.ptyPlan({
			...client,
			args: controlArgv(client.args),
			pipes: true,
			cols: 80,
			rows: 24,
			pixelWidth: 0,
			pixelHeight: 0,
		});
		if (plan === undefined)
			throw new Error(`DevHub cannot reach ${machine} to watch its terminals`);
		this.#plans.set(key, plan);
		this.#machines.set(key, machine);
		this.#o.ptyHost.watchMachine(key, plan.launch);
	}
}
