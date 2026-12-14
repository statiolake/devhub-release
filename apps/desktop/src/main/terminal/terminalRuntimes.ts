/**
 * One tmux adapter per machine, and one place that says so.
 *
 * There is one tmux server per machine, DevHub owns one socket on each of
 * them, and `TmuxTerminalRuntime` speaks to exactly one server — so there is
 * one adapter per machine and it is built the same way for every machine: its
 * `$HOME` read from that machine, the configured shell resolved on it, its tmux
 * obtained from it — `Runtime.tmuxProgram`: DevHub's own on every machine,
 * the one inside the app here and the one DevHub installs on a host — and
 * every command sent through its `exec`.
 *
 * The cache is not an optimisation, for the same reason `runtimeFor`'s is not:
 * an adapter *owns* things — the in-flight bring-up per socket, the accepted
 * tmux version, the operation gate a socket transition holds — and two of them
 * for one machine would be two gates, so a transition on one would not exclude
 * an attach through the other. It is keyed by `RuntimeId` and disposed with the
 * machine, beside `runtimeFor`, so "which adapters exist" has one answer.
 *
 * Building one costs round trips (a `$HOME`, two `command -v`), so it is done
 * once per machine and shared by everything that asks — which is why `for`
 * returns a promise and caches the promise rather than the value: two attaches
 * that arrive together on a machine DevHub has not spoken to yet must produce
 * one adapter, not two that raced.
 */

import { TmuxTerminalRuntime } from "./tmux.js";
import { dirname, join, posix } from "node:path";
import {
	REMOTE_DEVHUB_DIRECTORY,
	remoteCliBinDirectory,
	remoteProfileTag,
} from "./launcher.js";
import type { Runtime, RuntimeId } from "../runtime/runtime.js";
import type { SettingsReader } from "../shell/runningSettings.js";
import type { SocketName } from "./ports.js";
import { themePublicationIfInstalled } from "../shell/themePublication.js";
import { devhubProduct } from "../product.js";

export interface TerminalRuntimesOptions {
	/**
	 * The settings DevHub runs on, asked as each machine's adapter is built:
	 * `[runtimes] shell` and `tmux_args` as they are then.
	 */
	readonly settings: SettingsReader;
	readonly effectiveSocketName: string;
	/**
	 * `<configDirectory>/tmux.conf` on this Mac — the one user tmux config.
	 *
	 * Profile-aware because the config directory is: a development DevHub reads
	 * `~/.config/devhub-dev/tmux.conf` and the production one reads
	 * `~/.config/devhub/tmux.conf`, for the same reason they do not share a
	 * `settings.toml`. Each machine turns it into a path on itself
	 * (`Runtime.userTmuxConfig`), which for a host means a copy of it.
	 */
	readonly userTmuxConfigPath: string;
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
	readonly #adapters = new Map<RuntimeId, Promise<TmuxTerminalRuntime>>();
	#socketName: string;

	constructor(options: TerminalRuntimesOptions) {
		this.#options = options;
		this.#socketName = options.effectiveSocketName;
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
	forget(machine: RuntimeId): void {
		this.#adapters.delete(machine);
	}

	/**
	 * The socket every adapter is on, changed for all of them at once.
	 *
	 * A socket name is a config value and the config is one file, so a machine
	 * whose adapter was built before the change and one built after must not
	 * end up on two different sockets — which is a set of sessions DevHub can
	 * no longer see rather than a slower answer.
	 */
	/**
	 * State the colour theme again on every machine's DevHub server that is
	 * running (`themePublication.ts`). A machine that does not answer is
	 * reported to the caller; the others are still told.
	 */
	async publishThemeEnvironment(): Promise<void> {
		const results = await Promise.allSettled(
			(await this.live()).map((adapter) => adapter.publishThemeEnvironment()),
		);
		const failed = results.find(
			(result): result is PromiseRejectedResult => result.status === "rejected",
		);
		if (failed) throw failed.reason;
	}

	async setEffectiveSocket(name: SocketName): Promise<void> {
		this.#socketName = name;
		for (const adapter of await this.live()) adapter.setEffectiveSocket(name);
	}

	async #build(host: Runtime): Promise<TmuxTerminalRuntime> {
		const config = this.#options.settings.config;
		// The machine's own environment, asked of the machine. It used to be
		// this Mac's, handed in from `appController`, and a host's tmux server
		// was then started with this Mac's `PATH`, `TMPDIR` and
		// `__CFBundleIdentifier` on it — so `os.tmpdir()` in a pane over there
		// named a `/var/folders/…` that host has never had, and every `devhub -`
		// and `devhub --wait` failed with ENOENT on a path nothing could create.
		// See `Runtime.environment`.
		const environment = await host.environment();
		const searchPath = environment["PATH"] ?? "";
		const configuredShell = config.runtimes.shell;
		// Not an input of the adapter but a precondition of its panes: the
		// PATH below names the directory this writes. Alongside the questions
		// rather than after them, so it costs no round trip of its own.
		const devhubCommand =
			host.id === "local"
				? Promise.resolve()
				: this.#options.installDevhubCommand(host);
		const [home, scratch, tmux, shell] = await Promise.all([
			host.home(),
			host.scratchDirectory(),
			// Not `resolveProgram`: DevHub's own tmux, never the PATH's — the
			// app's here, the one DevHub installs on a host. See
			// `Runtime.tmuxProgram`.
			host.tmuxProgram(),
			host.resolveProgram(configuredShell, searchPath),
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
			shell:
				shell.kind === "unavailable"
					? undefined
					: {
							path: shell.value,
							basename: basenameOf(configuredShell),
						},
			tmuxArgs: config.runtimes.tmux_args,
			effectiveSocketName: this.#socketName,
			owner: this.#options.owner,
			scratchDirectory: scratch,
			// Its launch scripts, named so a sweep takes only its own: a host's
			// scratch directory is every DevHub profile's that reaches it.
			launchTag: remoteProfileTag(this.#options.controlSocketPath),
			...(this.#options.reportAnomaly === undefined
				? {}
				: { reportAnomaly: this.#options.reportAnomaly }),
			// The path on *this* Mac, not the machine's answer about it: the
			// adapter asks the machine on every bring-up, so that a config
			// written after DevHub started is a config DevHub applies. Resolving
			// it once here was how a fresh machine — dotfiles landing after the
			// first launch — got a tmux server that never read the file.
			userTmuxConfigSource: this.#options.userTmuxConfigPath,
			// Only for a machine that is not this one. The directory is derived
			// rather than reported by the launcher install, so a session created
			// before the first window on that host still has the right PATH.
			...(host.id === "local"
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
				directory:
					host.id === "local"
						? join(dirname(this.#options.controlSocketPath), "nvim-bin")
						: posix.join(
								home,
								REMOTE_DEVHUB_DIRECTORY,
								`nvim-${remoteProfileTag(this.#options.controlSocketPath)}`,
							),
			},
			host,
			// Asked each time it is stated, so a server started after a theme
			// change is started in the new one.
			themeEnvironment: () =>
				themePublicationIfInstalled()?.environmentFor(host.id) ?? {},
		});
	}
}

function basenameOf(configured: string): string {
	return configured.split("/").at(-1) ?? configured;
}

/**
 * The home as the place it is, not as the path that names it.
 *
 * The home is the Scratch session's root, and a session's root is identity:
 * `createSession` refuses a root that canonicalises to somewhere else, and
 * `sessionMatches` compares roots literally. A HOME reached through a symlink
 * (a short alias for a deep directory, or macOS's `/var` -> `/private/var`)
 * then made every bring-up a "conflict" with DevHub's own Scratch. So it is
 * canonicalised once, here; a home that cannot be resolved stays literal and
 * is refused as before, with the reason.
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
