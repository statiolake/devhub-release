/**
 * The settings DevHub is running on, and the one reader and writer of
 * `settings.toml` (`runningSettings.guard.test.ts`). How a change made outside
 * DevHub is taken: `docs/secrets.md`, "What the settings permit".
 *
 * `config` is always a `Config`. An entry DevHub cannot use costs that entry
 * alone. A file that cannot be read at all (not TOML) never leaves a hole for a
 * feature to fall into: at launch DevHub runs on `closedConfig` (the file may
 * have asked for less than a default gives), and after that on the last
 * settings it accepted. Neither is ever written back: a file that does not read
 * is not written, and a write of DevHub's leaves the entries it does not use as
 * the person wrote them (`ConfigStore.change`).
 */

import { oneAtATime } from "../../model/inTurn.js";
import { settingsRefused } from "../../model/requestRefusals.js";
import { failureStack, throwUnhandled } from "../../model/failure.js";
import { Listeners } from "../../model/listeners.js";
import { isMissing } from "../../model/isMissing.js";
import { maskConfig, unmaskConfig } from "../../model/configSecrets.js";
import { type SettingsChange, withEdits } from "../../model/settingsChange.js";
import { realpathSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { basename, dirname, join } from "node:path";
import type { AppError } from "../../model/appError.js";
import { applyInjectedTexts } from "../../model/injectedTexts.js";
import { ConfigError, type ConfigDiagnostic } from "../../model/configError.js";
import {
	ConfigStore,
	contentRevision,
	type ContentRevision,
	type LoadedConfig,
	isNoSettingsFile,
} from "../../model/configStore.js";
import {
	closedConfig,
	closedConfigSaid,
} from "../../model/configPermissions.js";
import {
	configLines,
	withProfileRuntimes,
	withoutReservedProfile,
	type Config,
	type SetAsideProfile,
} from "../../model/config.js";
import {
	defaultConfigPaths,
	retiredConfigFileText,
	retiredConfigFiles,
} from "../../model/configPaths.js";
import {
	DEFAULT_PROFILE,
	profileLocations,
	type ProfileLocations,
} from "../../model/profile.js";
import { hintSentences, leftOutNotice } from "../../model/diagnosticReason.js";
import {
	type PendingChange,
	WaitingChange,
	changedOutsideWords,
} from "../../model/pendingChange.js";
import { UNSHOWN_CHANGE } from "../../model/settingsDiff.js";
import {
	SETTINGS_FILE_NAME,
	USER_SETTINGS,
} from "../../model/workspaceSettings.js";
import { seedProfileSettings } from "../profileSeed.js";
import { followFolder, type FolderWatch } from "../runtime/followedFolder.js";
import { unfollowedFolders } from "./unfollowedFolders.js";
import { drawnLine } from "../../model/notice.js";
import { spelled } from "../../model/tomlPath.js";
import { SETTINGS_SECTION_NAMES } from "../../model/settingsSections.js";
import type { HeldFileOptions } from "./heldFile.js";

const RUNS_ON_LAST_ACCEPTED =
	"DevHub は最後に受け付けた設定で動作し続けています。";

export interface SettingsListener {
	/**
	 * DevHub runs on these settings from now on: a change made in DevHub, or the
	 * file reloaded.
	 */
	readonly accepted?: (config: Config) => void;
	/**
	 * The file was edited into something DevHub cannot read; what DevHub runs on
	 * has not changed. Said once per refusal.
	 */
	readonly refused?: (notice: AppError) => void;
	/**
	 * What was accepted leaves these entries of the file out; said after
	 * `accepted`, and not again while they are the same.
	 */
	readonly leftOut?: (leftOut: readonly ConfigDiagnostic[]) => void;
	readonly pending?: HeldFileOptions["pending"];
}

export interface SettingsReader {
	readonly config: Config;
}

export class RunningSettings implements SettingsReader {
	#config!: Config;
	/** What reads the file to act on it, or writes it, one at a time, in the order asked. */
	readonly #inTurn = oneAtATime();
	#setAside: SetAsideProfile | undefined;
	/** Whether `#config` came from the file, rather than being `closedConfig`. */
	#fromFile: boolean;
	/** The notice the launch raised, if it could not use the file. */
	readonly #launchRefusal: AppError | undefined;
	#said: string | undefined;
	#wholeRefused: boolean;
	/** The file as it is now, read and not adopted: it waits for the person. */
	readonly #waiting = new WaitingChange<LoadedConfig>((change) => {
		this.#listeners.each((listener) => listener.pending?.(change));
	});
	readonly #listeners = new Listeners<SettingsListener>();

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
			this.#said = this.#leftOutSaid(loaded.loaded.problems);
		} else {
			this.#use(withProfileRuntimes(closedConfig(), profile).config);
			this.#fromFile = false;
			this.#wholeRefused = true;
			this.#launchRefusal = this.#notice(loaded.diagnostic);
			this.#said = this.#launchRefusal.detail ?? undefined;
		}
	}

	/**
	 * The settings this run starts on, from this profile's file — seeding a new
	 * profile's file first. Never throws for the file: one DevHub cannot use is
	 * `closedConfig` and a notice (`launchRefusal`).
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
			console.error(
				"[devhub] settings could not be read:",
				failureStack(error),
			);
			return new RunningSettings(store, profile, {
				kind: "refused",
				diagnostic: diagnosticOf(error),
			});
		}
	}

	/** Its injected texts are in force from here on too. */
	#use(config: Config): void {
		const running = withoutReservedProfile(config);
		this.#config = running.config;
		this.#setAside = running.setAside;
		applyInjectedTexts(running.config.orchestrator.texts);
	}

	get config(): Config {
		return this.#config;
	}

	get setAside(): SetAsideProfile | undefined {
		return this.#setAside;
	}

	get file(): string {
		return this.store.paths.file;
	}

	/**
	 * The person's layer of the settings tree. Not read here: `WorkspaceSettings`
	 * reads it with the Workspaces' files.
	 */
	get editorSettingsFile(): string {
		return (
			this.store.paths.editorSettings ??
			join(dirname(this.store.paths.file), USER_SETTINGS)
		);
	}

	/** Why this run started without the file (`closedConfig`), when it did. */
	get launchRefusal(): AppError | undefined {
		return this.#launchRefusal;
	}

	/**
	 * What stands in the way of the whole file being what DevHub runs on, if
	 * anything does: the refusal of a file that does not read, or that entries of
	 * it are left out.
	 */
	get refusal(): string | undefined {
		if (this.#wholeRefused) return this.#said;
		const leftOut = this.leftOut();
		if (leftOut.length === 0) return undefined;
		return `${drawnLine(leftOutNotice(SETTINGS_FILE_NAME, leftOut))}一覧は設定の「${SETTINGS_SECTION_NAMES.Advanced}」にあります。`;
	}

	subscribe(listener: SettingsListener): () => void {
		return this.#listeners.add(listener);
	}

	watch(): () => void {
		return watchSettingsFile(this.file, () => this.check());
	}

	/**
	 * Read the file again. An edit DevHub can use waits for the person
	 * (`acceptPending`); one it cannot use is said. Resolves either way: a refused
	 * file is a notice, not a failure.
	 */
	check(): Promise<void> {
		return this.#inTurn(() => this.#check());
	}

	/** What the file says now is what DevHub runs by; nothing waits for the person's word. */
	#take(loaded: LoadedConfig): void {
		this.#waiting.withdraw();
		this.store.adopt(loaded);
		this.#accept(loaded);
	}

	async #check(): Promise<void> {
		let outcome: Awaited<ReturnType<ConfigStore["peek"]>>;
		try {
			outcome = await this.store.peek();
		} catch (error) {
			this.#waiting.withdraw();
			this.#refuse(diagnosticOf(error));
			return;
		}
		const current = this.store.current();
		if (outcome.kind === "changed" && current === undefined)
			return this.#take(outcome.loaded);
		if (current === undefined) return;
		const lines =
			outcome.kind === "unchanged"
				? undefined
				: pendingLines(current.config, outcome.loaded.config);
		if (outcome.kind === "changed" && lines?.length === 0)
			return this.#take(outcome.loaded);
		// The file reads again: the refusal of the whole of it no longer holds, and
		// the next breakage is said again. Entries the bytes in use leave out still
		// are (`#accept`).
		if (this.#wholeRefused) this.#accept(current);
		if (outcome.kind === "unchanged" || lines === undefined) {
			this.#waiting.withdraw();
			return;
		}
		this.#waiting.ask(
			{
				file: this.store.paths.file,
				revision: outcome.loaded.revision,
				lines,
			},
			outcome.loaded,
		);
	}

	get pending(): PendingChange | undefined {
		return this.#waiting.change;
	}

	/**
	 * The person said to reload the file as the diff of `revision` showed it. A
	 * file changed since is asked about again (`false`): nothing the person was
	 * not shown is applied by their answer to something else.
	 */
	acceptPending(revision: ContentRevision): Promise<boolean> {
		return this.#inTurn(async () => {
			await this.#check();
			let taken: LoadedConfig | undefined;
			this.#waiting.accept(revision, (loaded) => {
				this.store.adopt(loaded);
				taken = loaded;
			});
			if (taken === undefined) return false;
			this.#accept(taken);
			return true;
		});
	}

	/**
	 * The file's text, for a rewrite of it by DevHub itself (`secrets migrate`):
	 * only the text DevHub runs on. Another is refused, its question up. None:
	 * there is no file.
	 */
	async textToRewrite(): Promise<string | undefined> {
		const known = (text: string | undefined) =>
			text === undefined || this.#runsOn(text);
		const text = await this.#text();
		if (known(text)) return text;
		await this.check();
		this.checkWritable();
		// What was changed was no setting: DevHub runs on it now.
		const now = await this.#text();
		if (known(now)) return now;
		throw new ChangedOutside(this.store.paths.file);
	}

	async #text(): Promise<string | undefined> {
		try {
			return await this.store.readToWrite();
		} catch (error: unknown) {
			if (isNoSettingsFile(error)) return undefined;
			throw error;
		}
	}

	/**
	 * Whether `text` is the file DevHub runs on. With no file accepted yet, any
	 * text is: the first one read is read as at launch.
	 */
	#runsOn(text: string): boolean {
		const current = this.store.current();
		return current === undefined || current.revision === contentRevision(text);
	}

	/**
	 * DevHub itself rewrites the file, `from` as `text`, and runs on that from now
	 * on. Refused when the file is not `from` any more. A file that is not `text`
	 * right after was changed by something else, and is asked about as any such
	 * change is.
	 */
	rewrite(from: string, text: string): Promise<void> {
		return this.#inTurn(() => this.#rewrite(from, text));
	}

	async #rewrite(from: string, text: string): Promise<void> {
		try {
			await this.store.rewrite(from, text);
		} catch (error) {
			if (!isConflict(error)) throw error;
			await this.#check();
			this.checkWritable();
			throw error;
		}
		let outcome: Awaited<ReturnType<ConfigStore["peek"]>> | undefined;
		try {
			outcome = await this.store.peek();
		} catch {
			outcome = undefined;
		}
		if (
			outcome?.kind === "changed" &&
			outcome.loaded.revision === contentRevision(text)
		)
			return this.#take(outcome.loaded);
		await this.#check();
	}

	/**
	 * The file as DevHub last accepted it. The Settings window is told why there
	 * is none by the diagnostic the notice names, rather than the file being read
	 * again behind the watcher's back.
	 */
	editing(): LoadedConfig {
		const loaded = this.store.current();
		if (loaded === undefined) {
			throw new ConfigError(this.store.lastDiagnostic() ?? { code: "io" });
		}
		return loaded;
	}

	get revision(): ContentRevision | undefined {
		return this.store.current()?.revision;
	}

	diagnostic(): ConfigDiagnostic | undefined {
		return this.store.lastDiagnostic();
	}

	leftOut(): readonly ConfigDiagnostic[] {
		return this.store.current()?.problems ?? [];
	}

	unreadFiles(): readonly string[] {
		return retiredConfigFiles(dirname(this.file));
	}

	/**
	 * Refuse, as `change` would, while the file does not read at all or a change
	 * made outside DevHub waits: for what acts before it saves.
	 */
	checkWritable(): void {
		if (this.#waiting.change !== undefined)
			throw new ChangedOutside(this.store.paths.file);
		this.store.checkWritable();
	}

	/**
	 * Change the settings: `edit` of them as they are by its turn. Every write is
	 * one of these, one at a time, so none is made over settings another has
	 * changed.
	 */
	change(edit: (config: Config) => Config): Promise<void> {
		return this.#write((revision) => this.store.change(revision, edit));
	}

	/** Make a change of the Settings window's, which was sent the settings masked (`maskConfig`). */
	take(change: SettingsChange): Promise<void> {
		switch (change.kind) {
			case "edit":
				return this.change((config) =>
					unmaskConfig(withEdits(maskConfig(config), change.edits), config),
				);
			case "reset":
				return this.#write((revision) =>
					this.store.resetRows(revision, change.rows),
				);
			case "deleteLeftOut":
				return this.#write((revision) =>
					this.store.deleteLeftOut(revision, change.path),
				);
			case "writeInForce":
				return this.#write((revision) =>
					this.store.change(revision, (config) => config, [change.path]),
				);
		}
	}

	/**
	 * One write, over the settings as last accepted. A file that is not that one
	 * any more was changed outside DevHub, which is the person's to answer first;
	 * where it changed no setting it is taken in, and the write is made over it.
	 */
	#write(
		write: (revision: ContentRevision) => Promise<LoadedConfig>,
	): Promise<void> {
		return this.#inTurn(async () => {
			for (;;) {
				const { revision } = this.editing();
				try {
					this.#accept(await write(revision));
					return;
				} catch (error) {
					if (!isConflict(error)) throw error;
					await this.#check();
					this.checkWritable();
					if (this.editing().revision === revision) throw error;
				}
			}
		});
	}

	#accept(accepted: LoadedConfig): void {
		const before = this.#said;
		this.#use(withProfileRuntimes(accepted.config, this.profile).config);
		this.#fromFile = true;
		this.#wholeRefused = false;
		this.#said = this.#leftOutSaid(accepted.problems);
		this.#listeners.each((listener) => listener.accepted?.(this.#config));
		if (this.#said !== undefined && this.#said !== before)
			this.#listeners.each((listener) => listener.leftOut?.(accepted.problems));
	}

	#refuse(diagnostic: ConfigDiagnostic): void {
		const notice = this.#notice(diagnostic);
		// Another change of a file that stays broken is the same refusal: said once.
		if (notice.detail === this.#said) return;
		this.#said = notice.detail ?? undefined;
		this.#wholeRefused = true;
		this.#listeners.each((listener) => listener.refused?.(notice));
	}

	/**
	 * The entries left out as one text, the same while they are the same. Each is
	 * on the log, for a bug report.
	 */
	#leftOutSaid(problems: readonly ConfigDiagnostic[]): string | undefined {
		if (problems.length === 0) return undefined;
		const said = problems
			.map(({ code, path = [] }) => `${code} at ${spelled(path)}`)
			.join(", ");
		if (said !== this.#said)
			console.error(
				`[devhub] settings left out: ${this.store.paths.file}: ${said}`,
			);
		return said;
	}

	#notice(diagnostic: ConfigDiagnostic): AppError {
		return settingsRefused(
			this.store.paths.file,
			diagnostic,
			this.#fromFile
				? RUNS_ON_LAST_ACCEPTED
				: closedConfigSaid(hintSentences(diagnostic) === undefined),
		);
	}
}

const isConflict = (error: unknown): boolean =>
	error instanceof ConfigError && error.code === "conflict";

/**
 * The diff from the settings in use to a candidate's, in lines; none exactly
 * when the two are the same settings, value for value. The lines are of the
 * documents DevHub would write (`configLines`); settings that differ where
 * that document does not are still a line, so that nothing is ever run on
 * unasked for want of a way to show it.
 */
export function pendingLines(before: Config, after: Config): string[] {
	if (isDeepStrictEqual(before, after)) return [];
	const lines = configLines(before, after);
	return lines.length === 0 ? [UNSHOWN_CHANGE] : lines;
}

/**
 * A write of DevHub's own refused because a change made outside DevHub waits.
 * In the person's words alone: it is said where the write was asked for, a
 * conversation's picker or the command line.
 */
export class ChangedOutside extends ConfigError {
	constructor(file: string) {
		super({
			code: "conflict",
			hint: changedOutsideWords(file),
		});
		this.name = "ChangedOutside";
	}
}

export const SETTINGS_SETTLE_MS = 100;

/**
 * The paths `file` is at: itself, and its target when it is a link. A file not
 * there (yet) is itself.
 */
export function settingsPaths(file: string): readonly string[] {
	let target: string;
	try {
		target = realpathSync(file);
	} catch (error) {
		if (isMissing(error)) return [file];
		throw error;
	}
	return target === file ? [file] : [file, target];
}

/**
 * Follow `file`'s edits made outside the app: `check` when its folder says it
 * changed.
 *
 * The folder and not the file, because editors save by writing a new file and
 * renaming it over the old one (DevHub's own `writePersonFile` does), and a
 * watch on the file would follow the old one into oblivion. A file that is a
 * link (a dotfiles repository) is followed to its target's folder as well, and
 * the link is resolved again after each change, so a link pointed elsewhere is
 * followed there.
 */
export function watchSettingsFile(
	file: string,
	check: () => Promise<void>,
): () => void {
	const watchers = new Map<string, FolderWatch>();
	let settle: ReturnType<typeof setTimeout> | undefined;
	let stopped = false;
	const changed = (): void => {
		if (settle !== undefined) clearTimeout(settle);
		settle = setTimeout(() => {
			settle = undefined;
			if (stopped) return;
			follow();
			void check().catch(throwUnhandled);
		}, SETTINGS_SETTLE_MS);
	};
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
			const watcher = followFolder({
				folder,
				changed: (filename) => {
					// Some platforms name no file: then any change might be it.
					if (filename === null || filename === name) changed();
				},
				anew: changed,
				trouble: unfollowedFolders.of("settings", folder),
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

/**
 * Why a load failed. One that did for a reason the store did not name is
 * still the file not loading.
 */
function diagnosticOf(error: unknown): ConfigDiagnostic {
	return error instanceof ConfigError ? error.diagnostic : { code: "io" };
}
