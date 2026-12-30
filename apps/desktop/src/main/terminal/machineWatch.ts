/**
 * Main's side of `watch-machine` (`ptyHost/protocol.ts`), for every machine:
 * the layout (`pane/treeLayout.ts`) hears of its PTYs with no reading on a
 * timer.
 *
 * A stream ends with the machine's last PTY (its tmux session goes with its
 * last window), or with the host: the next `watch` opens it again, and a spawn
 * asks for one.
 */

import { type PtyId } from "../../model/ids.js";
import { machineId, type MachineId } from "../../model/machineId.js";
import { PTY_SESSION } from "../pty/tmux/names.js";
import type { MachinePtyEvent } from "../ptyHost/protocol.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import { controlLaunch } from "./attachments.js";
import type { PtyPlan } from "./pty.js";
import type { TerminalSurfacesOptions } from "./surfaces.js";
import type { TerminalRuntimes } from "./terminalRuntimes.js";
import type { PaneTerminals } from "../shell/paneTerminals.js";

const STREAM_KEY_END = `\u0000${PTY_SESSION}`;

/** As every view of the machine's PTYs names its stream (`surfaces.ts`). */
export function machineStreamKey(machine: MachineId): string {
	return `${machine}${STREAM_KEY_END}`;
}
/** The machine of a `machineStreamKey`. */
const machineOfStream = (key: string): MachineId =>
	machineId(key.slice(0, -STREAM_KEY_END.length));

export interface MachineWatchOptions {
	readonly ptyHost: PtyHostClient;
	readonly runtimeFor: TerminalSurfacesOptions["runtimeFor"];
	/**
	 * For what follows from something a machine said, which is no reason to
	 * connect to one that was let go of.
	 */
	readonly built: TerminalRuntimes["built"];
	readonly onEvent: (machine: MachineId, event: MachinePtyEvent) => void;
	readonly onServerLost: PaneTerminals["serverLost"];
	/** A stream's end that could not be read: said, never dropped. */
	readonly failed: (failure: unknown) => void;
}

export class MachineWatch {
	readonly #o: MachineWatchOptions;
	/** Each watched stream's slot on its machine (an SSH session on a host). */
	readonly #plans = new Map<string, PtyPlan>();
	readonly #machines = new Map<string, MachineId>();
	/** While its stream is up. */
	readonly #heard = new Map<MachineId, number>();
	#said = 0;
	/** By machine: the PTYs of the listing a watch was last asked for from. */
	readonly #askedFor = new Map<MachineId, string>();

	constructor(options: MachineWatchOptions) {
		this.#o = options;
		options.ptyHost.onPtyEvent((stream, event) => {
			const machine = this.#machines.get(stream);
			if (machine === undefined) return;
			// The first word of a stream is that it is up.
			if (event.kind === "watching" || this.#heard.has(machine))
				this.#heard.set(machine, ++this.#said);
			if (event.kind === "watching") this.#askedFor.delete(machine);
			else options.onEvent(machine, event);
		});
		// A view's stream too, which nothing here watches yet.
		options.ptyHost.onConfigRefused((stream, line) => {
			void options
				.built(machineOfStream(stream))
				?.then((runtime) => {
					runtime.server.configRefused(line);
				})
				.catch(options.failed);
		});
		options.ptyHost.onMachineEnded((stream, reason) => {
			this.#plans.get(stream)?.ended();
			this.#plans.delete(stream);
			const machine = this.#machines.get(stream);
			if (machine === undefined) return;
			this.#heard.delete(machine);
			void options
				.built(machine)
				?.then((runtime) => {
					if (runtime.server.streamLost(reason)) options.onServerLost(machine);
				})
				.catch(options.failed);
		});
	}

	/**
	 * A value that moves with every change the machine's stream says of its PTYs
	 * (one added, one that wrote, one that ended, a title), and none while main
	 * does not hear from it: not watched, not up yet, or ended. A listing taken
	 * while this was a value is the machine as it is for as long as the value
	 * stays.
	 */
	heard(machine: MachineId): number | undefined {
		return this.#heard.get(machine);
	}

	/**
	 * A listing found `ids` on the machine: its stream is watched, so that the
	 * next listings can be learned of rather than asked for. A watch that did not
	 * come up is asked again only once the machine's PTYs are others.
	 */
	listed(machine: MachineId, ids: readonly PtyId[]): void {
		if (ids.length === 0 || this.#plans.has(machineStreamKey(machine))) return;
		const these = [...ids].sort().join(" ");
		if (this.#askedFor.get(machine) === these) return;
		this.#askedFor.set(machine, these);
		this.watch(machine).catch(this.#o.failed);
	}

	/** Nothing when they are watched now. */
	async watch(machine: MachineId): Promise<void> {
		const key = machineStreamKey(machine);
		if (this.#plans.has(key)) return;
		const runtime = await this.#o.runtimeFor(machine);
		if (this.#plans.has(key)) return;
		const plan = runtime.ptyPlan(
			controlLaunch(runtime.streamClient(), {
				cols: 80,
				rows: 24,
				pixelWidth: 0,
				pixelHeight: 0,
			}),
		);
		if (plan === undefined)
			throw new Error(`DevHub cannot reach ${machine} to watch its terminals`);
		this.#plans.set(key, plan);
		this.#machines.set(key, machine);
		this.#o.ptyHost.watchMachine(key, plan.launch);
	}
}
