/**
 * The settings DevHub is running on: one object in memory, and the only thing
 * in the app that reads `settings.toml`.
 *
 * It owns the whole of what "the settings" means at run time: reading the
 * file, validating it, the policy for a file it cannot use, the one notice
 * that says so, watching the file for edits, holding an edit made outside
 * DevHub until the person says to reload it (`check`, `acceptPending`;
 * `docs/decisions/settings-reload.md`), and telling whoever depends on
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
 * on the defaults with every permission at its strictest value
 * (`closedConfig`: the file may have asked for less than a default gives),
 * and after that on the last settings it accepted, which is exactly what
 * the one notice about it says. Neither is ever written back: a file that
 * does not read is not written, and a write of DevHub's leaves the entries it
 * does not use in the file as the person wrote them (`ConfigStore.change`).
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

import { failureStack } from "../../model/failure.js";
import { Listeners } from "../../model/listeners.js";
import { isMissing } from "../../model/atomicFile.js";
import { maskConfig, unmaskConfig } from "../../model/configSecrets.js";
import { type SettingsChange, withEdits } from "../../model/settingsChange.js";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { basename, dirname, join } from "node:path";
import type { AppErrorWire } from "../../ipc/failure.js";
import { applyInjectedTexts } from "../../model/injectedTexts.js";
import { ConfigError, type ConfigDiagnostic } from "../../model/configError.js";
import {
	ConfigStore,
	contentRevision,
	type ContentRevision,
	type LoadedConfig,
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
import { RELOAD_LABEL, type PendingChange } from "../../model/pendingChange.js";
import { UNSHOWN_CHANGE } from "../../model/settingsDiff.js";
import { settingsRefused } from "../../model/wire.js";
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

/** What a refusal says DevHub runs on once it has accepted a file. */
const RUNS_ON_LAST_ACCEPTED =
	"DevHub は最後に受け付けた設定で動作し続けています。";

/** What a subscriber is told. */
export interface SettingsListener {
	/**
	 * Settings were accepted, and DevHub runs on them from now on: a change
	 * made in DevHub (`change`), or the file as something else changed it, once
	 * the person said to reload it (`acceptPending`).
	 */
	readonly accepted?: (config: Config) => void;
	/**
	 * The file was edited into something DevHub cannot read; what DevHub runs
	 * on has not changed. Said once per refusal.
	 */
	readonly refused?: (notice: AppErrorWire) => void;
	/**
	 * What was accepted leaves these entries of the file out (`leftOut`), said
	 * after `accepted`; not again while they are the same.
	 */
	readonly leftOut?: (leftOut: readonly ConfigDiagnostic[]) => void;
	/**
	 * The file was changed outside DevHub into settings DevHub can use, and
	 * they wait for the person's answer (`pending`); or (`undefined`) the
	 * change that waited no longer does: accepted, or the file put back.
	 * Said once per revision of the file.
	 */
	readonly pending?: (pending: PendingChange | undefined) => void;
}

/** What a consumer that only reads the settings needs of them. */
export interface SettingsReader {
	/** The settings DevHub is running on, now. Never missing. */
	readonly config: Config;
}

export class RunningSettings implements SettingsReader {
	#config!: Config;
	/** The last of what reads or writes the file in turn (`#inTurn`). */
	#last: Promise<unknown> = Promise.resolve();
	#setAside: SetAsideProfile | undefined;
	/** Whether `#config` came from the file, rather than being `closedConfig`. */
	#fromFile: boolean;
	/** The notice the launch raised, if it could not use the file. */
	readonly #launchRefusal: AppErrorWire | undefined;
	/** What was last said to be wrong with the file, so that what stays so is said once. */
	#said: string | undefined;
	/** Whether that is the whole file (rather than entries of the file in use). */
	#wholeRefused: boolean;
	/** The file as it is now, read and not adopted: it waits for the person. */
	#pending:
		| { readonly loaded: LoadedConfig; readonly change: PendingChange }
		| undefined;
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
	 * profile's file first. Never throws for the file: one DevHub cannot use
	 * is `closedConfig` and a notice (`launchRefusal`), not a reason not to
	 * start.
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
			console.error(
				"[devhub] settings could not be read:",
				failureStack(error),
			);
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

	/** Why this run started without the file (`closedConfig`), when it did. */
	get launchRefusal(): AppErrorWire | undefined {
		return this.#launchRefusal;
	}

	/**
	 * What stands in the way of the whole file being what DevHub runs on, if
	 * anything does: the refusal of a file that does not read (its place, the
	 * reason, and what DevHub runs on instead), or that entries of it are left
	 * out (`leftOutNotice`; which they are is `leftOut`).
	 * Level-triggered: what a view of the settings' effects says while it
	 * holds, beside the one notice.
	 */
	get refusal(): string | undefined {
		if (this.#wholeRefused) return this.#said;
		const leftOut = this.leftOut();
		if (leftOut.length === 0) return undefined;
		return `${drawnLine(leftOutNotice(SETTINGS_FILE_NAME, leftOut))}一覧は設定の「${SETTINGS_SECTION_NAMES.Advanced}」にあります。`;
	}

	/** Be told when the settings change, or when an edit is refused. */
	subscribe(listener: SettingsListener): () => void {
		return this.#listeners.add(listener);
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
	 * Read the file again. An edit DevHub can use is not adopted: it waits
	 * for the person (`pending`, said to every subscriber once per revision
	 * of the file), and DevHub runs on what it has until `acceptPending`.
	 * One that changes no setting (a comment, the order of keys) is adopted as it
	 * is, there being nothing to ask. One DevHub cannot use is said (once)
	 * and changes nothing DevHub runs on. Resolves either way: a refused
	 * file is a notice, not a failure.
	 *
	 * The first file DevHub can read in a run that started without one (the
	 * file was not TOML at launch) is adopted as the file is at launch: read,
	 * not asked.
	 */
	check(): Promise<void> {
		return this.#inTurn(() => this.#check());
	}

	async #check(): Promise<void> {
		let outcome: Awaited<ReturnType<ConfigStore["peek"]>>;
		try {
			outcome = await this.store.peek();
		} catch (error) {
			// Nothing of a file that does not read waits for an answer.
			this.#withdraw();
			this.#refuse(
				error instanceof ConfigError ? error.diagnostic : { code: "io" },
			);
			return;
		}
		const current = this.store.current();
		if (outcome.kind === "changed" && current === undefined) {
			this.store.adopt(outcome.loaded);
			this.#accept(outcome.loaded);
			return;
		}
		if (current === undefined) return;
		const lines =
			outcome.kind === "unchanged"
				? undefined
				: pendingLines(current.config, outcome.loaded.config);
		if (outcome.kind === "changed" && lines?.length === 0) {
			this.#withdraw();
			this.store.adopt(outcome.loaded);
			this.#accept(outcome.loaded);
			return;
		}
		// The file reads again while a refusal of the whole file stood: that
		// refusal no longer holds, and is over as a fixed file's is (the next
		// breakage is said again). Entries the bytes in use leave out still
		// are (`#accept`).
		if (this.#wholeRefused) this.#accept(current);
		if (outcome.kind === "unchanged" || lines === undefined) {
			// Put back as it was last accepted: nothing waits.
			this.#withdraw();
			return;
		}
		if (this.#pending?.loaded.revision === outcome.loaded.revision) return;
		const change: PendingChange = {
			file: this.store.paths.file,
			revision: outcome.loaded.revision,
			lines,
		};
		this.#pending = { loaded: outcome.loaded, change };
		this.#listeners.each((listener) => listener.pending?.(change));
	}

	/**
	 * The change to the file that waits for the person's answer, if one does:
	 * the diff from the settings DevHub runs on to the file as it is now.
	 * Level-triggered: what the Settings window shows while it waits.
	 */
	get pending(): PendingChange | undefined {
		return this.#pending?.change;
	}

	/**
	 * The person said to reload the file as the diff of `revision` showed it:
	 * DevHub runs on it from now on. The answer is for those bytes alone. A
	 * file changed since is not applied: it is read again and asked again,
	 * with its own diff (`false`), so that nothing the person was not shown
	 * is ever applied by their answer to something else.
	 */
	acceptPending(revision: ContentRevision): Promise<boolean> {
		return this.#inTurn(async () => {
			await this.#check();
			const pending = this.#pending;
			if (pending === undefined || pending.loaded.revision !== revision)
				return false;
			this.#pending = undefined;
			this.store.adopt(pending.loaded);
			this.#listeners.each((listener) => listener.pending?.(undefined));
			this.#accept(pending.loaded);
			return true;
		});
	}

	/** Nothing waits any more, said if something did. */
	#withdraw(): void {
		if (this.#pending === undefined) return;
		this.#pending = undefined;
		this.#listeners.each((listener) => listener.pending?.(undefined));
	}

	/**
	 * The file's text, for a rewrite of it by DevHub itself (`secrets
	 * migrate`, `rewrite`): only the text DevHub runs on, for a rewrite is run
	 * on at once and must not carry along a change the person has not been
	 * shown. Another is refused, as every write of DevHub's own is then
	 * (`checkWritable`), its question up. None: there is no file.
	 */
	async textToRewrite(): Promise<string | undefined> {
		const text = await this.#text();
		if (text === undefined || this.#runsOn(text)) return text;
		await this.check();
		this.checkWritable();
		// What was changed was no setting: DevHub runs on it now.
		const now = await this.#text();
		if (now === undefined || this.#runsOn(now)) return now;
		throw new ChangedOutside(this.store.paths.file);
	}

	async #text(): Promise<string | undefined> {
		try {
			return await readFile(this.file, "utf8");
		} catch (error: unknown) {
			if (isMissing(error)) return undefined;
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
	 * DevHub itself rewrites the file, `from` as `text`, over the file it runs
	 * on (`textToRewrite`): it runs on that from now on, as on a save of the Settings
	 * window. Refused when the file is not `from` any more. A file that is not
	 * `text` right after was changed by something else, and is asked about as
	 * any such change is.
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
			// Said by `check`, as any file that does not read.
			outcome = undefined;
		}
		if (
			outcome?.kind === "changed" &&
			outcome.loaded.revision === contentRevision(text)
		) {
			this.#withdraw();
			this.store.adopt(outcome.loaded);
			this.#accept(outcome.loaded);
			return;
		}
		await this.#check();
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

	/** Which file DevHub runs on: the last accepted one's revision, if any was. */
	get revision(): ContentRevision | undefined {
		return this.store.current()?.revision;
	}

	/** What is wrong with the file now, if it does not read at all. */
	diagnostic(): ConfigDiagnostic | undefined {
		return this.store.lastDiagnostic();
	}

	/** The entries of the file DevHub runs without, each with its key and why. */
	leftOut(): readonly ConfigDiagnostic[] {
		return this.store.current()?.problems ?? [];
	}

	/** The settings files beside it by names DevHub no longer reads, as they are there now. */
	unreadFiles(): readonly string[] {
		return retiredConfigFiles(dirname(this.file));
	}

	/**
	 * Refuse, as `change` would, while the file does not read at all or a change
	 * made outside DevHub waits: for what acts before it saves.
	 */
	checkWritable(): void {
		if (this.#pending !== undefined)
			throw new ChangedOutside(this.store.paths.file);
		this.store.checkWritable();
	}

	/**
	 * Change the settings: `edit` of them as they are by its turn, written over
	 * them; DevHub runs on the result from now on. An act of the person's, in
	 * DevHub: never asked about. Every write is one of these, one at a time, so
	 * none is made over settings another has changed; whoever shows the
	 * settings hears of it as of any other (`accepted`).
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

	/** What reads the file to act on it, or writes it, one at a time, in the order asked. */
	#inTurn<T>(act: () => Promise<T>): Promise<T> {
		const mine = this.#last.then(act);
		this.#last = mine.catch(() => undefined);
		return mine;
	}

	/**
	 * One write, over the settings as last accepted, in its turn. A file that
	 * is not that one any more was changed outside DevHub: that is the
	 * person's to answer first, and is asked as the refusal is said; where it
	 * changed no setting it is taken in, and the write is made over it.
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
					// The change that waits, or why the file as it is now does not read.
					this.checkWritable();
					if (this.editing().revision === revision) throw error;
				}
			}
		});
	}

	/**
	 * Run on `accepted` from now on; and say the entries of it left out, if
	 * any, unless that is what is said already.
	 */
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
		// The watcher reads the file every few seconds, and a file that stays
		// broken is the same refusal each time: it is said once.
		if (notice.detail === this.#said) return;
		this.#said = notice.detail ?? undefined;
		this.#wholeRefused = true;
		this.#listeners.each((listener) => listener.refused?.(notice));
	}

	/**
	 * The entries left out of the settings in use as one text, the same while
	 * they are the same; none: none was. Each is on the log, for a bug report.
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

	/**
	 * The one notice, naming the file, the key and the reason, and what DevHub
	 * is running on instead: until a file has been accepted, the defaults
	 * with every permission at its strictest value, each named, and what
	 * ends that (`closedConfigSaid`), unless the reason says its own way
	 * back; the last accepted settings after.
	 */
	#notice(diagnostic: ConfigDiagnostic): AppErrorWire {
		return settingsRefused(
			this.store.paths.file,
			diagnostic,
			this.#fromFile
				? RUNS_ON_LAST_ACCEPTED
				: closedConfigSaid(hintSentences(diagnostic) === undefined),
		);
	}
}

/** Whether a write was refused because the file is not the one it was made over. */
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
 * A write of DevHub's own refused because the file was changed outside
 * DevHub and that change waits for the person: a `conflict`, in the
 * person's words alone (it is said where the write was asked for, a
 * conversation's picker or the command line), with what to do.
 */
export class ChangedOutside extends ConfigError {
	constructor(file: string) {
		super({
			code: "conflict",
			hint: `${basename(file)} が DevHub の外で変更されていて、その変更がまだ適用されていないため、書き込みませんでした。通知の「${RELOAD_LABEL}」でその変更を適用するか、ファイルを元に戻してから、もう一度行ってください。`,
		});
		this.name = "ChangedOutside";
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
		if (isMissing(error)) return [file];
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
 * and renaming it over the old one (DevHub's own `writePersonFile` does), and
 * a watch on the file would follow the old one into oblivion. A file that
 * is a link (a dotfiles repository) is followed to its target's folder as
 * well, and the link is resolved again after each change, so a link
 * pointed elsewhere is followed there. Events within `SETTINGS_SETTLE_MS`
 * are one read: an editor's save is several. A watch that ends is begun
 * again and the file read then (`runtime/followedFolder.ts`); one that
 * cannot be is said (`unfollowedFolders.ts`).
 */
export function watchSettingsFile(
	file: string,
	check: () => Promise<void>,
): () => void {
	const watchers = new Map<string, FolderWatch>();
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
