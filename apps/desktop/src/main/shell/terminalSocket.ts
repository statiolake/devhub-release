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
	/** Whether this run started from a state file that did not exist. */
	readonly freshState: boolean;
	readonly model: () => AppModel;
	readonly services: Pick<LateServices, "terminals">;
}

/**
 * On `name` now, with the sessions of `unasked` left on the socket before.
 * What was left on `name` itself is where every sweep looks again.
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

	/** The socket the terminals are on now, by its name. */
	get effective(): string {
		return this.#ports.saved().current.tmux.effective_socket_name;
	}

	/**
	 * The tmux socket the settings name is the one in effect, where taking it
	 * is the whole of the change. Said before the terminals are made, and on
	 * disk before any runs (`AppController.recordRun`).
	 *
	 * On a state file that has never existed it is: there are no sessions to
	 * migrate. Once a run has owned sessions on a socket, the configured name
	 * becomes a request Settings has to apply, because switching silently
	 * would abandon them.
	 *
	 * A non-default profile is the exception, and for the same reason its
	 * settings cannot name a socket: its whole purpose is to be a DevHub that
	 * shares no tmux server with the other one, so its socket is adopted
	 * whether or not this is a first run.
	 */
	adoptConfigured(): void {
		const profile = activeProfile();
		const configured = profile.isDefault
			? this.#ports.config().runtimes.tmux_socket_name
			: profile.tmuxSocketName;
		if (
			(!this.#ports.freshState && profile.isDefault) ||
			this.effective === configured
		)
			return;
		this.#ports.saved().change("tmux", onSocket(configured));
	}

	/**
	 * What the socket a person is asking DevHub to move to looks like.
	 *
	 * Read-only, and the same probe the runtime uses for its own health, so the
	 * question the confirmation asks is the situation the migration will meet.
	 */
	async preflight(name: string): Promise<SocketPreflight> {
		return (await this.#ports.services.terminals.local()).owned.preflight(
			socketName(name),
		);
	}

	/**
	 * Move DevHub's terminal sessions onto another socket.
	 *
	 * The order is the whole correctness argument. Every attached client is
	 * detached first, because a client of a session that is about to be killed
	 * is a client reading a closed pipe. Then one transition permit is held
	 * across the entire migration, so no ordinary operation can create a session
	 * on the socket being left behind — which is why the calls inside are the
	 * ungated `transition*` variants: taking the gate again under a permit we
	 * are already holding would deadlock, by design.
	 *
	 * Nothing here is caught. A migration that fails part-way must surface as a
	 * failure with the effective socket unchanged, not as an app that quietly
	 * believes it moved.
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
