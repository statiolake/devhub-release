/**
 * One tmux adapter per machine. The cache is not an optimisation: an adapter
 * owns things (the in-flight bring-up per socket, the accepted tmux version,
 * the operation gate a socket transition holds), and two for one machine would
 * be two gates, so a transition on one would not exclude an attach through the
 * other.
 *
 * The promise is cached rather than the value: two attaches that arrive
 * together on a machine DevHub has not spoken to yet must produce one adapter.
 */

import type { MachineId } from "../../model/machineId.js";
import {
	TmuxTerminalRuntime,
	type TmuxTerminalRuntimeOptions,
} from "./tmux.js";
import { throwRejected } from "../../model/failure.js";
import { dirname, join } from "node:path";
import { remoteCliBinDirectory, remotePaneToolsDirectory } from "./launcher.js";
import { remoteProfileTag } from "../runtime/profileTag.js";
import type { Runtime } from "../runtime/runtime.js";
import type { SettingsReader } from "../shell/runningSettings.js";
import type { SocketName } from "./ports.js";
import { themePublicationIfInstalled } from "../shell/themePublication.js";
import { devhubProduct } from "../product.js";
import { isThisMachine } from "../../model/machineId.js";
import type { DevhubCommands } from "../shell/devhubCommands.js";

export interface TerminalRuntimesOptions
	extends Pick<
		TmuxTerminalRuntimeOptions,
		"effectiveSocketName" | "owner" | "named" | "reportAnomaly"
	> {
	readonly runtime: (machine: MachineId) => Runtime;
	/**
	 * `[runtimes] tmux_args` is read as each machine's adapter is built, the
	 * shell and the history as each terminal is started.
	 */
	readonly settings: SettingsReader;
	readonly controlSocketPath: string;
	/**
	 * Awaited before the machine's adapter exists, so no pane there is created
	 * before the command it is told it has. It does not reject.
	 */
	readonly installDevhubCommand: DevhubCommands["installDevhubCommand"];
}

export class TerminalRuntimes {
	readonly #options: TerminalRuntimesOptions;
	readonly #adapters = new Map<MachineId, Promise<TmuxTerminalRuntime>>();
	#socketName: string;
	/** What the machines were last told (`settingsChanged`). */
	#historyLines: number;

	constructor(options: TerminalRuntimesOptions) {
		this.#options = options;
		this.#socketName = options.effectiveSocketName;
		this.#historyLines = options.settings.config.terminal.history_lines;
	}

	async for(machine: MachineId): Promise<TmuxTerminalRuntime> {
		const existing = this.#adapters.get(machine);
		if (existing) return existing;
		const built = this.#build(this.#options.runtime(machine));
		this.#adapters.set(machine, built);
		// A machine that could not be reached must not leave a rejected promise in
		// the cache: it would never be tried again.
		built.catch(() => {
			if (this.#adapters.get(machine) === built) this.#adapters.delete(machine);
		});
		return built;
	}

	/**
	 * The adapter of a machine DevHub is on, or none: for what follows from
	 * something it said, which is no reason to connect to a machine that was
	 * let go of (`forget`).
	 */
	built(machine: MachineId): Promise<TmuxTerminalRuntime> | undefined {
		return this.#adapters.get(machine);
	}

	async live(): Promise<readonly TmuxTerminalRuntime[]> {
		const built: TmuxTerminalRuntime[] = [];
		for (const pending of this.#adapters.values()) {
			// A machine that failed to answer has no adapter.
			const adapter = await pending.catch(() => undefined);
			if (adapter) built.push(adapter);
		}
		return built;
	}

	/** The tmux sessions on it stay. */
	forget(machine: MachineId): void {
		this.#adapters.delete(machine);
	}

	settingsChanged(): void {
		const lines = this.#options.settings.config.terminal.history_lines;
		if (lines === this.#historyLines) return;
		this.#historyLines = lines;
		this.publishSettings().catch((failure: unknown) => {
			this.#options.reportAnomaly?.(
				failure,
				"開いているターミナルへの、履歴の長さの反映",
			);
		});
	}

	/**
	 * On every machine. One that does not answer is reported to the caller; the
	 * others are still told.
	 */
	async publishSettings(): Promise<void> {
		const results = await Promise.allSettled(
			(await this.live()).map((adapter) => adapter.publishSettings()),
		);
		throwRejected(results);
	}

	/**
	 * Changed for all at once: a machine whose adapter was built before the
	 * change and one built after must not end up on two sockets, which is a set
	 * of sessions DevHub can no longer see.
	 */
	async setEffectiveSocket(name: SocketName): Promise<void> {
		this.#socketName = name;
		for (const adapter of await this.live()) adapter.server.setSocket(name);
	}

	async #build(host: Runtime): Promise<TmuxTerminalRuntime> {
		const config = this.#options.settings.config;
		// The machine's own environment, never this one's: a host's tmux server
		// started with this machine's `TMPDIR` would name a directory to every pane
		// that the host does not have.
		const environment = await host.environment();
		// Not an input of the adapter but a precondition of its panes, whose PATH
		// names the directory this writes. Alongside the questions, so it costs no
		// round trip of its own.
		const devhubCommand = isThisMachine(host.id)
			? Promise.resolve()
			: this.#options.installDevhubCommand(host);
		const [home, scratch, tmux] = await Promise.all([
			host.home(),
			host.scratchDirectory(),
			host.tmuxProgram(),
		]);
		await devhubCommand;
		return new TmuxTerminalRuntime({
			context: { home: await canonicalHome(host, home), environment },
			tmux,
			serverVersion: devhubProduct().tmuxVersion,
			shell: () => this.#options.settings.config.terminal.shell,
			tmuxArgs: config.runtimes.tmux_args,
			effectiveSocketName: this.#socketName,
			owner: this.#options.owner,
			named: this.#options.named,
			scratchDirectory: scratch,
			launchTag: remoteProfileTag(this.#options.controlSocketPath),
			...(this.#options.reportAnomaly === undefined
				? {}
				: { reportAnomaly: this.#options.reportAnomaly }),
			...(isThisMachine(host.id)
				? { controlSocketPath: this.#options.controlSocketPath }
				: {
						paneBinDirectory: remoteCliBinDirectory(
							home,
							this.#options.controlSocketPath,
						),
					}),
			// The name it has always had, so a shell started before this build keeps
			// the same tools on its PATH.
			paneTools: {
				directory: isThisMachine(host.id)
					? join(dirname(this.#options.controlSocketPath), "nvim-bin")
					: remotePaneToolsDirectory(home, this.#options.controlSocketPath),
			},
			host,
			historyLines: () => this.#options.settings.config.terminal.history_lines,
			themeEnvironment: () =>
				themePublicationIfInstalled()?.environmentFor(host.id) ?? {},
		});
	}
}

/**
 * The home as the place it is: a session's root is compared with it literally,
 * and a HOME reached through a symlink (a short alias for a deep directory, or
 * macOS's `/var` -> `/private/var`) would have DevHub's own sessions read as
 * somebody else's. One that cannot be resolved stays literal and is refused
 * later, with the reason.
 */
export async function canonicalHome(
	host: Pick<Runtime, "realpath">,
	home: string,
): Promise<string> {
	try {
		return await host.realpath(home);
	} catch {
		return home;
	}
}
