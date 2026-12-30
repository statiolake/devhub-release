/**
 * The tmux socket DevHub's terminals are on, kept in the state: which it is,
 * and moving off it (`socketChange.ts`).
 */

import type { BesidesModel } from "../../model/stateRecord.js";
import type { AppModel } from "../../model/appModel.js";
import type { MachineId } from "../../model/machineId.js";
import type { Config } from "../../model/config.js";
import { activeProfile } from "../../model/profile.js";
import type { SocketPreflight } from "../../model/socketPreflight.js";
import { socketName } from "../terminal/ports.js";
import type { LateServices } from "./lateServices.js";
import type { SavedState } from "./savedState.js";
import { changeSocket } from "./socketChange.js";
import { workspaceMachines } from "./workspaceMachines.js";

export interface TerminalSocketPorts {
	readonly config: () => Pick<Config, "runtimes">;
	readonly saved: () => Pick<SavedState, "change" | "current" | "write">;
	readonly freshState: boolean;
	readonly model: () => AppModel;
	readonly services: Pick<LateServices, "terminals">;
}

/**
 * On `name` now, with the sessions of `unasked` left on the socket before. What
 * was left on `name` itself is where every sweep looks again.
 */
const onSocket =
	(name: string, unasked: readonly MachineId[] = []) =>
	({ effective_socket_name, left = [] }: Tmux): Tmux => {
		const remain = [
			...left.filter(
				(one) =>
					one.socket_name !== name &&
					!(
						one.socket_name === effective_socket_name &&
						unasked.includes(one.machine)
					),
			),
			...unasked.map((machine) => ({
				machine,
				socket_name: effective_socket_name,
			})),
		];
		return {
			effective_socket_name: name,
			...(remain.length === 0 ? {} : { left: remain }),
		};
	};

type Tmux = BesidesModel["tmux"];

export class TerminalSocket {
	readonly #ports: TerminalSocketPorts;

	constructor(ports: TerminalSocketPorts) {
		this.#ports = ports;
	}

	get effective(): string {
		return this.#ports.saved().current.tmux.effective_socket_name;
	}

	/**
	 * The socket the settings name is the one in effect, where taking it is the
	 * whole of the change. Before the terminals are made, and on disk before any
	 * runs (`AppController.recordRun`).
	 *
	 * That is so on a state file that has never existed. Once a run has owned
	 * sessions on a socket, the configured name is a request Settings has to
	 * apply: switching silently would abandon them.
	 *
	 * Another profile's socket is always adopted: such a DevHub shares no tmux
	 * server with the other one, and its settings cannot name one.
	 */
	adoptConfigured(): void {
		const profile = activeProfile();
		// Another profile's own name is in its settings already
		// (`withProfileRuntimes`).
		const configured = this.#ports.config().runtimes.tmux_socket_name;
		if (
			(!this.#ports.freshState && profile.isDefault) ||
			this.effective === configured
		)
			return;
		this.#ports.saved().change("tmux", onSocket(configured));
	}

	/**
	 * Read-only, and the same probe the runtime uses for its own health: the
	 * confirmation asks about the situation the move will meet.
	 */
	async preflight(name: string): Promise<SocketPreflight> {
		return (await this.#ports.services.terminals.local()).owned.preflight(
			socketName(name),
		);
	}

	/**
	 * Move DevHub's terminal sessions onto another socket.
	 *
	 * The order matters. Every attached client is let go of first, because a
	 * client of a session that is about to be ended reads a closed pipe. Then one
	 * transition permit is held across the whole move, so that no ordinary
	 * operation can make a session on the socket being left; the calls inside are
	 * the ungated `transition*` variants, since taking the gate again under that
	 * permit would deadlock.
	 *
	 * Nothing here is caught: a move that fails part-way surfaces as a failure
	 * with the effective socket unchanged.
	 */
	async change(name: string): Promise<void> {
		const wiring = this.#ports.services.terminals;
		await changeSocket(
			{
				current: this.effective,
				letGo: () => {
					wiring.service.surfaces.detachAll();
				},
				machines: () => workspaceMachines(this.#ports.model()),
				runtimeFor: async (machine) =>
					(await wiring.runtimes.for(machine)).owned,
				adopt: async (next) => {
					await wiring.runtimes.setEffectiveSocket(next);
					const saved = this.#ports.saved();
					const asked = workspaceMachines(this.#ports.model());
					saved.change(
						"tmux",
						onSocket(
							next,
							saved.current.session_machines.filter(
								(machine) => !asked.includes(machine),
							),
						),
					);
					await saved.write();
				},
			},
			name,
		);
	}
}
