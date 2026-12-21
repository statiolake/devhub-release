/**
 * The settings DevHub is running on: one object in memory, and the only thing
 * in the app that reads `settings.toml`.
 *
 * It owns the whole of what "the settings" means at run time: reading the
 * file, validating it, the policy for a file it cannot use, the one notice
 * that says so, watching the file for edits, and telling whoever depends on
 * the settings that they changed. Everything else asks it (`config`) or
 * subscribes to it (`subscribe`). Nothing else opens, parses or re-validates
 * the file — not the window that is made before the controller, not the
 * Settings window, not a terminal or an Agent — and `runningSettings.guard.test.ts`
 * keeps it that way.
 *
 * `config` is always a `Config`. An entry of the file DevHub cannot use (a
 * misspelt key, a value it does not take) costs that entry alone: the rest
 * of the file is what DevHub runs on, and the one notice names each entry
 * left out and why (`readConfig`). A file that cannot be read at all (not
 * TOML) never leaves a hole for a feature to fall into: at launch DevHub runs
 * on the defaults, and after that on the last settings it accepted, which is
 * exactly what the one notice about it says. Neither is ever written back:
 * the file stays as the person wrote it (`ConfigStore.save` refuses to write
 * over entries it left out).
 *
 * There used to be more. The launch left the config `undefined`, and every
 * consumer decided for itself what no settings meant: the Agents' usage-limit
 * and cache settings threw the refusal at their caller — a GUI Agent's
 * conversation, which asks for them on every change, took that for a failure
 * it did not expect and stopped following its Agent ("Conversation stopped");
 * the appearance every terminal pane asks for threw it too, so no terminal
 * could draw; the profile list was "unavailable", so no Agent could be
 * started from the window or from the `devhub` command; and the window, made
 * before the controller, read the file a second time on its own.
 */

import { realpathSync, watch as fsWatch, type FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AppErrorWire } from "../../ipc/appShell.js";
import { applyInjectedTexts } from "../../model/injectedTexts.js";
import {
	ConfigError,
	ConfigStore,
	defaultConfig,
	defaultConfigPaths,
	retiredConfigFileText,
	retiredConfigFiles,
	withProfileRuntimes,
	withoutReservedProfile,
	type Config,
	type SetAsideProfile,
	type ConfigDiagnostic,
	type ConfigScopeKey,
	type ContentRevision,
	type LoadedConfig,
} from "../../model/config.js";
import {
	DEFAULT_PROFILE,
	profileLocations,
	type ProfileLocations,
} from "../../model/profile.js";
import { settingsLeftOut, settingsRefused } from "../../model/wire.js";
import { USER_SETTINGS } from "../../model/workspaceSettings.js";
import { seedProfileSettings } from "../profileSeed.js";

/** What a subscriber is told. */
export interface SettingsListener {
	/**
	 * Settings were accepted, and DevHub runs on them from now on. `from` is
	 * where they came from: an edit to the file (seen by the watcher or by
	 * Settings' Reload), or the Settings window, which wrote the file itself.
	 */
	readonly accepted?: (config: Config, from: "file" | "settings") => void;
	/**
	 * The file was edited into something DevHub cannot use, whole (what DevHub
	 * runs on has not changed) or in part (entries left out of what was
	 * accepted, said after `accepted`). Said once per refusal.
	 */
	readonly refused?: (notice: AppErrorWire) => void;
}

/** What a consumer that only reads the settings needs of them. */
export interface SettingsReader {
	/** The settings DevHub is running on, now. Never missing. */
	readonly config: Config;
}

export class RunningSettings implements SettingsReader {
	#config!: Config;
	#setAside: SetAsideProfile | undefined;
	/** Whether `#config` came from the file, rather than being the defaults. */
	#fromFile: boolean;
	/** The notice the launch raised, if it could not use the file, or all of it. */
	readonly #launchRefusal: AppErrorWire | undefined;
	/** The last refusal said, so a file that stays broken is said once. */
	#lastRefusal: string | undefined;
	/** Whether that refusal is of the whole file (rather than of entries of the file in use). */
	#wholeRefused: boolean;
	readonly #listeners = new Set<SettingsListener>();

	private constructor(
		private readonly store: ConfigStore,
		private readonly profile: ProfileLocations,
		loaded:
			| { readonly kind: "loaded"; readonly loaded: LoadedConfig }
			| { readonly kind: "refused"; readonly diagnostic: ConfigDiagnostic },
	) {
		if (loaded.kind === "loaded") {
			this.#use(withProfileRuntimes(loaded.loaded.config, profile).config);
			this.#fromFile = true;
			this.#wholeRefused = false;
			this.#launchRefusal = this.#leftOutNotice(loaded.loaded.problems);
		} else {
			this.#use(withProfileRuntimes(defaultConfig(), profile).config);
			this.#fromFile = false;
			this.#wholeRefused = true;
			this.#launchRefusal = this.#notice(loaded.diagnostic);
		}
		this.#lastRefusal = this.#launchRefusal?.detail ?? undefined;
	}

	/**
	 * The settings this run starts on, from this profile's file — seeding a new
	 * profile's file first. Never throws for the file: one DevHub cannot use
	 * is the defaults and a notice (`launchRefusal`), not a reason not to start.
	 */
	static async open(
		profile: ProfileLocations,
		home: string,
	): Promise<RunningSettings> {
		const seeded = seedProfileSettings(
			profile,
			profileLocations(DEFAULT_PROFILE, home),
		);
		if (seeded.kind === "copied") {
			console.log(
				`[devhub] profile ${profile.profile}: seeded ${seeded.to} from ${seeded.from}${seeded.notRead.length === 0 ? "" : `; ${seeded.notRead.join(", ")} in the profile's folder ${seeded.notRead.length === 1 ? "is" : "are"} not read (an old settings file name)`}`,
			);
		}
		return RunningSettings.load(
			new ConfigStore(defaultConfigPaths(home)),
			profile,
		);
	}

	/** `open`, on a store the caller made: the tests' way in. */
	static async load(
		store: ConfigStore,
		profile: ProfileLocations,
	): Promise<RunningSettings> {
		// A settings file left at a retired name is said once, at start: it is
		// not read.
		for (const path of retiredConfigFiles(dirname(store.paths.file)))
			console.warn(
				`[devhub] settings: ${path}: ${retiredConfigFileText(basename(path))}`,
			);
		try {
			const loaded = await store.load();
			const overridden = withProfileRuntimes(
				loaded.config,
				profile,
			).overriddenSocketName;
			if (overridden !== undefined) {
				console.log(
					`[devhub] profile ${profile.profile}: runtimes.tmux_socket_name = "${overridden}" is ignored here; this profile uses "${profile.tmuxSocketName}"`,
				);
			}
			return new RunningSettings(store, profile, {
				kind: "loaded",
				loaded,
			});
		} catch (error) {
			// Said here too, because a person who cannot open Settings still has
			// the log.
			console.error("[devhub] settings could not be read:", error);
			// A load that failed for a reason the store did not name is still
			// the file not loading; the log has the error itself.
			const diagnostic: ConfigDiagnostic =
				error instanceof ConfigError ? error.diagnostic : { code: "io" };
			return new RunningSettings(store, profile, {
				kind: "refused",
				diagnostic,
			});
		}
	}

	/**
	 * `config` the settings now, its injected texts in force, without a
	 * profile under the orchestrator's own id (`withoutReservedProfile`).
	 */
	#use(config: Config): void {
		const running = withoutReservedProfile(config);
		this.#config = running.config;
		this.#setAside = running.setAside;
		applyInjectedTexts(running.config.orchestrator.texts);
	}

	/** The settings DevHub is running on, now. Never missing. */
	get config(): Config {
		return this.#config;
	}

	/**
	 * The profile the file gives the orchestrator's own id, which DevHub runs
	 * without (`withoutReservedProfile`); none: there is none.
	 */
	get setAside(): SetAsideProfile | undefined {
		return this.#setAside;
	}

	/** The file. */
	get file(): string {
		return this.store.paths.file;
	}

	/**
	 * `editor-settings.toml` beside the file: the user layer of
	 * the language servers' settings tree. Not read here: it is not this
	 * file's, and `WorkspaceSettings` reads it with the Workspaces' files.
	 */
	get editorSettingsFile(): string {
		return (
			this.store.paths.editorSettings ??
			join(dirname(this.store.paths.file), USER_SETTINGS)
		);
	}

	/**
	 * Why this run started on the defaults, when it did; or which entries of
	 * the file it started without, when there were any.
	 */
	get launchRefusal(): AppErrorWire | undefined {
		return this.#launchRefusal;
	}

	/**
	 * The refusal that stands now, if the file is refused, whole or in part:
	 * its sentence (the file, each key, the reason, and what DevHub runs on
	 * instead).
	 * Level-triggered: what a view of the settings' effects says while it
	 * holds, beside the one notice.
	 */
	get refusal(): string | undefined {
		return this.#lastRefusal;
	}

	/** Be told when the settings change, or when an edit is refused. */
	subscribe(listener: SettingsListener): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	/**
	 * Follow edits made outside the app: `check` when the file's folder says
	 * the file changed (`watchSettingsFile`). The returned function stops it.
	 * It replaced a read and a hash of the file every two seconds.
	 */
	watch(): () => void {
		return watchSettingsFile(this.file, () => this.check());
	}

	/**
	 * Read the file again. An edit DevHub can use is adopted and said to every
	 * subscriber; one it cannot is said (once) and changes nothing DevHub runs
	 * on. Resolves either way: a refused file is a notice, not a failure.
	 */
	async check(): Promise<void> {
		let outcome: Awaited<ReturnType<ConfigStore["reload"]>>;
		try {
			outcome = await this.store.reload();
		} catch (error) {
			this.#refuse(
				error instanceof ConfigError ? error.diagnostic : { code: "io" },
			);
			return;
		}
		if (outcome.kind === "applied") {
			this.#accept(outcome.loaded, "file");
			return;
		}
		// Put back as it was last accepted while a refusal of the whole file
		// stood: nothing new to run on, but that refusal no longer holds, and
		// is over as a fixed file's is (the next breakage is said again).
		// Entries those bytes leave out still are (`#accept`).
		const current = this.store.current();
		if (this.#wholeRefused && current !== undefined)
			this.#accept(current, "file");
	}

	// The Settings window is the file's editor. What follows is what it edits
	// with: the file as it was last accepted, and writes that are adopted the
	// moment they land.

	/**
	 * The file as DevHub last accepted it, with the revision a write must be
	 * made over. A file DevHub has never been able to use has none, and the
	 * editor is told why — the same diagnostic the notice names — rather than
	 * the file being read again behind the watcher's back.
	 */
	editing(): LoadedConfig {
		const loaded = this.store.current();
		if (loaded === undefined) {
			throw new ConfigError(this.store.lastDiagnostic() ?? { code: "io" });
		}
		return loaded;
	}

	/** What is wrong with the file now, if it does not read at all. */
	diagnostic(): ConfigDiagnostic | undefined {
		return this.store.lastDiagnostic();
	}

	/** The entries of the file DevHub runs without, each with its key and why. */
	leftOut(): readonly ConfigDiagnostic[] {
		return this.store.current()?.problems ?? [];
	}

	/**
	 * Refuse, as `save` would, while the file is not read whole: for what
	 * acts before it saves.
	 */
	checkWritable(): void {
		this.store.checkWritable();
	}

	/** Write `config` over `revision`; DevHub runs on it from now on. */
	async save(revision: ContentRevision, config: Config): Promise<LoadedConfig> {
		const saved = await this.store.save(revision, config);
		this.#accept(saved, "settings");
		return saved;
	}

	/** Put `keys` back to their defaults in the file; DevHub runs on the result. */
	async resetScope(
		revision: ContentRevision,
		keys: readonly ConfigScopeKey[],
	): Promise<LoadedConfig> {
		const saved = await this.store.resetScope(revision, keys);
		this.#accept(saved, "settings");
		return saved;
	}

	/**
	 * Run on `accepted` from now on; and say the entries of it left out, if
	 * any, unless that is what is said already (`refusal` stands through
	 * `accepted`, so a subscriber keeps a notice that still holds).
	 */
	#accept(accepted: LoadedConfig, from: "file" | "settings"): void {
		const before = this.#lastRefusal;
		const leftOut = this.#leftOutNotice(accepted.problems);
		this.#use(withProfileRuntimes(accepted.config, this.profile).config);
		this.#fromFile = true;
		this.#wholeRefused = false;
		this.#lastRefusal = leftOut?.detail ?? undefined;
		this.#tell((listener) => listener.accepted?.(this.#config, from));
		if (leftOut !== undefined && leftOut.detail !== before)
			this.#tell((listener) => listener.refused?.(leftOut));
	}

	#refuse(diagnostic: ConfigDiagnostic): void {
		const notice = this.#notice(diagnostic);
		// The watcher reads the file every few seconds, and a file that stays
		// broken is the same refusal each time: it is said once.
		if (notice.detail === this.#lastRefusal) return;
		this.#lastRefusal = notice.detail ?? undefined;
		this.#wholeRefused = true;
		this.#tell((listener) => listener.refused?.(notice));
	}

	/** The one notice of the entries left out of the settings in use; none: none was. */
	#leftOutNotice(
		problems: readonly ConfigDiagnostic[],
	): AppErrorWire | undefined {
		return problems.length === 0
			? undefined
			: settingsLeftOut(this.store.paths.file, problems);
	}

	/**
	 * Every subscriber is told, whichever of them throws; the first failure is
	 * rethrown once they all have been.
	 */
	#tell(each: (listener: SettingsListener) => void): void {
		let failure: { readonly error: unknown } | undefined;
		for (const listener of [...this.#listeners]) {
			try {
				each(listener);
			} catch (error) {
				failure ??= { error };
			}
		}
		if (failure !== undefined) throw failure.error;
	}

	/**
	 * The one notice, naming the file, the key and the reason, and what DevHub
	 * is running on instead: the defaults until a file has been accepted, the
	 * last accepted settings after.
	 */
	#notice(diagnostic: ConfigDiagnostic): AppErrorWire {
		return settingsRefused(
			this.store.paths.file,
			diagnostic,
			this.#fromFile ? "the last accepted settings" : "the defaults",
		);
	}
}

/** How long a burst of events in the settings' folder is waited out: one read. */
export const SETTINGS_SETTLE_MS = 100;

/**
 * The paths `file` is at: itself, and its target when it is a link. A file
 * not there (yet) is itself: its folder says when it comes.
 */
export function settingsPaths(file: string): readonly string[] {
	let target: string;
	try {
		target = realpathSync(file);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [file];
		throw error;
	}
	return target === file ? [file] : [file, target];
}

/**
 * Follow `file`'s edits made outside the app: `check` when its folder says it
 * changed (`RunningSettings.watch`, and `editor-settings.toml`'s).
 * The returned function stops it.
 *
 * The folder and not the file, because editors save by writing a new file
 * and renaming it over the old one (DevHub's own `atomicWrite` does), and
 * a watch on the file would follow the old one into oblivion. A file that
 * is a link (a dotfiles repository) is followed to its target's folder as
 * well, and the link is resolved again after each change, so a link
 * pointed elsewhere is followed there. Events within `SETTINGS_SETTLE_MS`
 * are one read: an editor's save is several. A watch that fails (no
 * inotify watches left, the folder removed) is not swallowed: it goes to
 * the main process's root, as a subscriber's failure does.
 */
export function watchSettingsFile(
	file: string,
	check: () => Promise<void>,
): () => void {
	const watchers = new Map<string, FSWatcher>();
	let settle: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	const fail = (error: unknown): void => {
		queueMicrotask(() => {
			throw error;
		});
	};
	const changed = (): void => {
		if (settle !== undefined) clearTimeout(settle);
		settle = setTimeout(() => {
			settle = undefined;
			if (stopped) return;
			follow();
			void check().catch(fail);
		}, SETTINGS_SETTLE_MS);
	};
	/** Watch exactly the folders the file is in now: the link's and its target's. */
	const follow = (): void => {
		const wanted = new Map<string, string>();
		for (const path of settingsPaths(file))
			wanted.set(dirname(path), basename(path));
		for (const [folder, watcher] of watchers) {
			if (wanted.has(folder)) continue;
			watcher.close();
			watchers.delete(folder);
		}
		for (const [folder, name] of wanted) {
			if (watchers.has(folder)) continue;
			const watcher = fsWatch(folder, (_event, filename) => {
				// Some platforms name no file: then any change might be it.
				if (filename === null || filename === name) changed();
			});
			watcher.on("error", (error) => {
				watcher.close();
				watchers.delete(folder);
				fail(
					new Error(`DevHub stopped following ${file}`, {
						cause: error,
					}),
				);
			});
			watchers.set(folder, watcher);
		}
	};
	follow();
	return () => {
		stopped = true;
		if (settle !== undefined) clearTimeout(settle);
		for (const watcher of watchers.values()) watcher.close();
		watchers.clear();
	};
}
