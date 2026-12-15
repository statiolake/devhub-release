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

import { PTY_SESSION } from "../pty/tmux/names.js";
import type { MachinePtyEvent } from "../ptyHost/protocol.js";
import type { PtyHostClient } from "../ptyHost/client.js";
import type { RuntimeId } from "../runtime/runtime.js";
import { controlArgv } from "./attachments.js";
import type { PtyPlan } from "./pty.js";
import type { TmuxTerminalRuntime } from "./tmux.js";

/** The machine's stream, as every view of its PTYs names it (`surfaces.ts`). */
export function machineStreamKey(machine: RuntimeId): string {
	return `${machine}\u0000${PTY_SESSION}`;
}

export interface MachineWatchOptions {
	readonly ptyHost: PtyHostClient;
	readonly runtimeFor: (machine: RuntimeId) => Promise<TmuxTerminalRuntime>;
	readonly onEvent: (machine: RuntimeId, event: MachinePtyEvent) => void;
	/**
	 * The machine's tmux server died under its stream (said once, by the
	 * runtime, as a command that saw it would): every PTY on it is gone.
	 */
	readonly onServerLost: (machine: RuntimeId, reason: string) => void;
	/** A stream's end that could not be read: said, never dropped. */
	readonly failed: (failure: unknown) => void;
}

export class MachineWatch {
	readonly #o: MachineWatchOptions;
	/** Each watched stream's slot on its machine (an SSH session on a host). */
	readonly #plans = new Map<string, PtyPlan>();
	readonly #machines = new Map<string, RuntimeId>();

	constructor(options: MachineWatchOptions) {
		this.#o = options;
		options.ptyHost.onPtyEvent((stream, event) => {
			const machine = this.#machines.get(stream);
			if (machine !== undefined) options.onEvent(machine, event);
		});
		options.ptyHost.onMachineEnded((stream, reason) => {
			this.#plans.get(stream)?.ended();
			this.#plans.delete(stream);
			const machine = this.#machines.get(stream);
			if (machine === undefined) return;
			void options
				.runtimeFor(machine)
				.then((runtime) => {
					if (runtime.streamLost(reason)) options.onServerLost(machine, reason);
				})
				.catch(options.failed);
		});
	}

	/** Watch the machine's PTYs, if they are not watched now. */
	async watch(machine: RuntimeId): Promise<void> {
		const key = machineStreamKey(machine);
		if (this.#plans.has(key)) return;
		const runtime = await this.#o.runtimeFor(machine);
		if (this.#plans.has(key)) return;
		const plan = runtime.ptyPlan({
			file: runtime.tmuxPath(),
			args: controlArgv(runtime.attachArgv(`=${PTY_SESSION}`)),
			pipes: true,
			cwd: runtime.contextHome,
			cols: 80,
			rows: 24,
			pixelWidth: 0,
			pixelHeight: 0,
			env: { ...runtime.tmuxEnv() },
		});
		if (plan === undefined)
			throw new Error(`DevHub cannot reach ${machine} to watch its terminals`);
		this.#plans.set(key, plan);
		this.#machines.set(key, machine);
		this.#o.ptyHost.watchMachine(key, plan.launch);
	}
}
