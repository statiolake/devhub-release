/**
 * One tmux adapter per machine, and one place that says so.
 *
 * There is one tmux server per machine, DevHub owns one socket on each of
 * them, and `TmuxTerminalRuntime` speaks to exactly one server — so there is
 * one adapter per machine and it is built the same way for every machine: its
 * `$HOME` read from that machine, its tmux
 * obtained from it — `Runtime.tmuxProgram`: DevHub's own on every machine,
 * the one inside the app here and the one DevHub installs on a host — and
 * every command sent through its `exec`.
 *
 * The cache is not an optimisation, for the same reason `runtimeFor`'s is not:
 * an adapter *owns* things — the in-flight bring-up per socket, the accepted
 * tmux version, the operation gate a socket transition holds — and two of them
 * for one machine would be two gates, so a transition on one would not exclude
 * an attach through the other. It is keyed by `MachineId` and disposed with the
 * machine, beside `runtimeFor`, so "which adapters exist" has one answer.
 *
 * Building one costs round trips (a `$HOME`, its directories), so it is done
 * once per machine and shared by everything that asks — which is why `for`
 * returns a promise and caches the promise rather than the value: two attaches
 * that arrive together on a machine DevHub has not spoken to yet must produce
 * one adapter, not two that raced.
 */

import { LIVE_DIRECTORY } from "../runtime/machineHome.js";
import type { MachineId } from "../../model/machineId.js";
import { TmuxTerminalRuntime } from "./tmux.js";
import { dirname, join, posix } from "node:path";
import { remoteCliBinDirectory, remoteProfileTag } from "./launcher.js";
import type { Runtime } from "../runtime/runtime.js";
import type { SettingsReader } from "../shell/runningSettings.js";
import type { SocketName, StateNames } from "./ports.js";
import { themePublicationIfInstalled } from "../shell/themePublication.js";
import { devhubProduct } from "../product.js";
import { isThisMachine } from "../../model/machineId.js";

export interface TerminalRuntimesOptions {
	/**
	 * The settings DevHub runs on, asked as each machine's adapter is built:
	 * `[runtimes] tmux_args` as it is then, the shell and the history as each
	 * terminal is started.
	 */
	readonly settings: SettingsReader;
	readonly effectiveSocketName: string;
	/**
	 * This DevHub's control socket, on this Mac.
	 *
	 * Read here only to name a directory on *another* machine: the `devhub`
	 * command DevHub writes on a host lives under a directory tagged with a
	 * digest of this path, so that two DevHub profiles reaching one host do not
	 * put two `devhub` scripts at one name. See `remoteCliBinDirectory`.
	 */
	readonly controlSocketPath: string;
	/** This DevHub's owner id (`terminal/owner.ts`), for every machine's sessions. */
	readonly owner: string;
	/** `TmuxTerminalRuntimeOptions.named`. */
	readonly named: () => StateNames;
	/** Where an anomaly nobody is waiting for goes (`TmuxTerminalRuntimeOptions.reportAnomaly`). */
	readonly reportAnomaly?: (failure: unknown, what: string) => void;
	/**
	 * Put DevHub's `devhub` command on a machine that is not this one: the
	 * shim in `remoteCliBinDirectory`, which every pane there has in front of
	 * its PATH, and the control socket it reaches DevHub through.
	 *
	 * Awaited before the machine's adapter exists, so no pane there is created
	 * before the command it is told it has. It does not reject: a machine
	 * whose command could not be put there still gets its terminals, and the
	 * failure is reported by whoever installs it (`terminalLauncherFor`).
	 */
	readonly installDevhubCommand: (host: Runtime) => Promise<void>;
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

	/**
	 * The adapter for one machine, built if this is the first time it is asked
	 * for.
	 */
	async for(host: Runtime): Promise<TmuxTerminalRuntime> {
		const existing = this.#adapters.get(host.id);
		if (existing) return existing;
		const built = this.#build(host);
		this.#adapters.set(host.id, built);
		// A machine that could not be reached must not leave a rejected promise
		// in the cache: every later attach would be answered with the failure of
		// the first one, and a host that came back would never be tried again.
		built.catch(() => {
			if (this.#adapters.get(host.id) === built) this.#adapters.delete(host.id);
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

	/** Every adapter that has been built, for shutdown and for a reading. */
	async live(): Promise<readonly TmuxTerminalRuntime[]> {
		const built: TmuxTerminalRuntime[] = [];
		for (const pending of this.#adapters.values()) {
			// A machine that failed to answer has no adapter to shut down, and
			// that is the whole of what its rejection means here.
			const adapter = await pending.catch(() => undefined);
			if (adapter) built.push(adapter);
		}
		return built;
	}

	/**
	 * Let go of a machine no Workspace is on any more.
	 *
	 * The tmux sessions on it stay: that is the point of the runtime, and the
	 * adapter is only the thing that talks to them.
	 */
	forget(machine: MachineId): void {
		this.#adapters.delete(machine);
	}

	/**
	 * Settings were accepted: a changed history length is told to every
	 * machine. One that does not answer is reported, and is told with the next
	 * terminal opened on it (`TmuxTerminalRuntime.ptySpawn`).
	 */
	settingsChanged(): void {
		const lines = this.#options.settings.config.terminal.history_lines;
		if (lines === this.#historyLines) return;
		this.#historyLines = lines;
		this.publishSettings().catch((failure: unknown) => {
			this.#options.reportAnomaly?.(
				failure,
				"Telling the open terminals how much history to keep",
			);
		});
	}

	/**
	 * State the colour theme (`themePublication.ts`) and the history's length
	 * again on every machine's DevHub server that is running. A machine that does not answer is
	 * reported to the caller; the others are still told.
	 */
	async publishSettings(): Promise<void> {
		const results = await Promise.allSettled(
			(await this.live()).map((adapter) => adapter.publishSettings()),
		);
		const failed = results.find(
			(result): result is PromiseRejectedResult => result.status === "rejected",
		);
		if (failed) throw failed.reason;
	}

	/**
	 * The socket every adapter is on, changed for all of them at once.
	 *
	 * A socket name is a config value and the config is one file, so a machine
	 * whose adapter was built before the change and one built after must not
	 * end up on two different sockets — which is a set of sessions DevHub can
	 * no longer see rather than a slower answer.
	 */
	async setEffectiveSocket(name: SocketName): Promise<void> {
		this.#socketName = name;
		for (const adapter of await this.live()) adapter.server.setSocket(name);
	}

	async #build(host: Runtime): Promise<TmuxTerminalRuntime> {
		const config = this.#options.settings.config;
		// The machine's own environment, asked of the machine, never this one's:
		// a host's tmux server started with this machine's `TMPDIR` would name a
		// directory to every pane that the host does not have.
		// See `Runtime.environment`.
		const environment = await host.environment();
		// Not an input of the adapter but a precondition of its panes: the
		// PATH below names the directory this writes. Alongside the questions
		// rather than after them, so it costs no round trip of its own.
		const devhubCommand = isThisMachine(host.id)
			? Promise.resolve()
			: this.#options.installDevhubCommand(host);
		const [home, scratch, tmux] = await Promise.all([
			host.home(),
			host.scratchDirectory(),
			// Not `resolveProgram`: DevHub's own tmux, never the PATH's — the
			// app's here, the one DevHub installs on a host. See
			// `Runtime.tmuxProgram`.
			host.tmuxProgram(),
		]);
		await devhubCommand;
		return new TmuxTerminalRuntime({
			context: { home: await canonicalHome(host, home), environment },
			tmux:
				tmux.kind === "unavailable"
					? { kind: "unavailable", reason: tmux.reason }
					: {
							kind: "resolved",
							value: {
								path: tmux.path,
								basename: "tmux",
							},
						},
			tmuxEnvironment: tmux.kind === "resolved" ? tmux.environment : {},
			// The version every server it drives must be: the one it runs.
			serverVersion: devhubProduct().tmuxVersion,
			shell: () => this.#options.settings.config.terminal.shell,
			tmuxArgs: config.runtimes.tmux_args,
			effectiveSocketName: this.#socketName,
			owner: this.#options.owner,
			named: this.#options.named,
			scratchDirectory: scratch,
			// Its launch scripts, named so a sweep takes only its own: a host's
			// scratch directory is every DevHub profile's that reaches it.
			launchTag: remoteProfileTag(this.#options.controlSocketPath),
			...(this.#options.reportAnomaly === undefined
				? {}
				: { reportAnomaly: this.#options.reportAnomaly }),
			// The control socket here; a host's `devhub` directory, derived
			// rather than reported by the launcher install, so a PTY started
			// before the first window on that host still has the right PATH.
			...(isThisMachine(host.id)
				? { controlSocketPath: this.#options.controlSocketPath }
				: {
						paneBinDirectory: remoteCliBinDirectory(
							home,
							this.#options.controlSocketPath,
						),
					}),
			// The pane tools (`terminal/paneTools.ts`): beside the control
			// socket here, beside the `devhub` command on a host. The
			// directory's name is the one it has always had, so a shell
			// started before this build keeps the same tools on its PATH.
			paneTools: {
				directory: isThisMachine(host.id)
					? join(dirname(this.#options.controlSocketPath), "nvim-bin")
					: posix.join(
							home,
							LIVE_DIRECTORY.terminal,
							`nvim-${remoteProfileTag(this.#options.controlSocketPath)}`,
						),
			},
			host,
			historyLines: () => this.#options.settings.config.terminal.history_lines,
			// Asked each time it is stated, so a server started after a theme
			// change is started in the new one.
			themeEnvironment: () =>
				themePublicationIfInstalled()?.environmentFor(host.id) ?? {},
		});
	}
}

/**
 * The home as the place it is, not as the path that names it.
 *
 * The home is what a marked session's root is read against (`isMarked`), and
 * a root is compared literally; a PTY's folder must be its canonical path
 * (`checkPtyRoot`). A HOME reached through a symlink (a short alias for a
 * deep directory, or macOS's `/var` -> `/private/var`) would then meet
 * DevHub's own sessions as somebody else's. So it is canonicalised once,
 * here; a home that cannot be resolved stays literal and is refused as
 * before, with the reason.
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
