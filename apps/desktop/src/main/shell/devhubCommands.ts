/**
 * The `devhub` command on each machine DevHub's terminals run on: installed
 * once a machine, before its first pane is made, and said when it could not
 * be. What is installed, and how it reaches DevHub, is the machine's own
 * (`Runtime.terminalLauncher`).
 */

import { NO_DEVHUB_COMMAND } from "../../model/failureCatalogue.js";
import type { MachineId } from "../../model/machineId.js";
import { noticeOf, type Notices } from "./notices.js";
import {
	errorWireAt,
	withReason,
	withSummary,
	failureText,
	failureStack,
	reasonOf,
} from "../../model/failure.js";
import { type Reason, reasonIn } from "../../model/refusal.js";
import { controlSocketPath } from "../cli/protocol.js";
import type { SocketHolder } from "../runtime/controlForward.js";
import type { HostRoads } from "../cli/hostRoads.js";
import { type Runtime, type TerminalLauncher } from "../runtime/runtime.js";
import { machineCalled } from "../../model/machineName.js";
import { DEVHUB_SKILLS } from "../agent/devhubSkill.js";
import type { TerminalLauncherStatus } from "../diagnostics/metrics.js";

export interface DevhubCommandsPorts {
	readonly notices: Notices;
	/** This profile's user-data directory. */
	readonly userDataPath: string;
	/** The sockets the hosts' commands come to. */
	readonly roads: Pick<HostRoads, "socketOf">;
	/** Which DevHub this is, to another on the same host. */
	readonly holder: SocketHolder;
}

/** The `devhub` command on every machine DevHub has terminals on. */
export class DevhubCommands {
	readonly #ports: DevhubCommandsPorts;

	constructor(ports: DevhubCommandsPorts) {
		this.#ports = ports;
	}

	/** The launcher installation, asked for once per machine. */
	readonly #launchers = new Map<MachineId, Promise<TerminalLauncher>>();

	/** What became of each of those, for `devhub --metrics`. */
	readonly #launcherStatus = new Map<MachineId, TerminalLauncherStatus>();

	/**
	 * The `devhub` command on this machine, installed if need be.
	 *
	 * One answer per machine, remembered, because installing it is files written
	 * over a network and a socket forwarded, and a second ask for the same host
	 * must not redo either. It is not remembered *across* a failure: a host that
	 * was unreachable when first asked is asked again by the second, which is
	 * how it recovers without a restart.
	 *
	 * However it ends, it ends in `launcherStatus`, which is what `devhub
	 * --metrics` prints, so "where can a pane reach DevHub" is one reading.
	 */
	terminalLauncherFor(runtime: Runtime): Promise<TerminalLauncher> {
		const existing = this.#launchers.get(runtime.id);
		if (existing) return existing;
		const installed = this.#installTerminalLauncher(runtime);
		this.#launchers.set(runtime.id, installed);
		void installed.then(
			(launcher) => {
				if (this.#launchers.get(runtime.id) !== installed) return;
				this.#launcherStatus.set(runtime.id, {
					machine: runtime.id,
					installed: true,
					reason: launcher.unreachable?.message,
				});
			},
			(error: unknown) => {
				if (this.#launchers.get(runtime.id) !== installed) return;
				this.#launchers.delete(runtime.id);
				this.#launcherStatus.set(runtime.id, {
					machine: runtime.id,
					installed: false,
					reason: failureText(error),
				});
			},
		);
		return installed;
	}

	/**
	 * Put the `devhub` command on a machine whose terminals are about to be
	 * reached, and say so when it could not be.
	 *
	 * Its terminals are not refused for it: a pane without `devhub` is still a
	 * shell on that machine. But it is never silent — the log gets the stack,
	 * `devhub --metrics` the reason (`terminalLauncherFor`), and the person the
	 * app's alert — because a pane where `devhub` is "command not found" for no
	 * stated reason is the failure nobody goes looking for.
	 */
	async installDevhubCommand(runtime: Runtime): Promise<void> {
		let reason: Reason | undefined;
		try {
			reason = (await this.terminalLauncherFor(runtime)).unreachable;
		} catch (error: unknown) {
			console.error(
				`[devhub] the devhub command on ${runtime.id} could not be installed`,
				failureStack(error),
			);
			reason = reasonOf(error);
		}
		// Let go of meanwhile (`forget`): nothing of it stands to be said.
		if (this.#launcherStatus.has(runtime.id)) this.#say(runtime, reason);
	}

	/** Say why the command of `runtime` is of no use now, or that it is again. */
	#say(runtime: Pick<Runtime, "id" | "names">, reason?: Reason): void {
		const key = `devhub-command:${runtime.id}`;
		if (reason === undefined) {
			this.#ports.notices.resolve(key);
			return;
		}
		console.error(
			`[devhub] the devhub command on ${runtime.id}: ${reason.message}`,
		);
		this.#ports.notices.report(
			noticeOf(
				withSummary(
					withReason(
						errorWireAt("terminal_launcher_unavailable"),
						reasonIn(
							reason,
							(why) => `${runtime.id}: ${why}`,
							(why) => why,
						),
					),
					`${machineCalled(runtime.names, "の")}${NO_DEVHUB_COMMAND}`,
				),
				{ key, kind: "devhub-command" },
			),
		);
	}

	/**
	 * Ask one machine for its `devhub` command.
	 *
	 * `async` so that everything here — a user-data directory that is not there
	 * yet, a bundle the build did not produce — fails the returned promise
	 * rather than the caller's stack. One failure path is what lets
	 * `terminalLauncherFor` record every outcome in one place.
	 */
	async #installTerminalLauncher(
		runtime: Pick<Runtime, "id" | "names" | "terminalLauncher">,
	): Promise<TerminalLauncher> {
		return runtime.terminalLauncher({
			controlSocketPath: controlSocketPath(this.#ports.userDataPath),
			roadSocket: () => this.#ports.roads.socketOf(runtime.id),
			holder: this.#ports.holder,
			onStatusChange: (reason, held) => {
				if (!this.#launchers.has(runtime.id)) return;
				// A connection that comes and goes is the machine's to say.
				if (reason === undefined || held) this.#say(runtime, reason);
				this.#launcherStatus.set(runtime.id, {
					machine: runtime.id,
					installed: true,
					reason: reason?.message,
				});
			},
			skillTexts: (cli) =>
				Object.fromEntries(
					Object.entries(DEVHUB_SKILLS).map(([name, one]) => [
						name,
						one.text(cli),
					]),
				),
		});
	}

	/** What became of the installation on each machine, for `devhub --metrics`. */
	statuses(): readonly TerminalLauncherStatus[] {
		return [...this.#launcherStatus.values()];
	}

	/** The machine is let go of: its command is installed afresh when it is next asked for. */
	forget(machine: MachineId): void {
		this.#launchers.delete(machine);
		this.#launcherStatus.delete(machine);
		this.#ports.notices.resolve(`devhub-command:${machine}`);
	}
}
