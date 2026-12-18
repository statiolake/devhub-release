/**
 * What the settings window shows about extensions, and asks main to do
 * (`docs/editor-extensions.md`, "Packaging, versions, updates"). Main
 * decides (`main/extensions/service.ts`); these are only what it shows.
 * Nothing is installed, allowed or updated but by a press here.
 */

export type ExtensionStateWire =
	/**
	 * Configured, and its version is not installed: never installed, or
	 * another tag is (`installedTag`).
	 */
	| "not-installed"
	/**
	 * Its configured version is installed and has not been allowed what it
	 * asks for (`asks`), or asks for more than was allowed: it does not run.
	 */
	| "not-allowed"
	/** Its configured version is installed and allowed: it may run. */
	| "installed"
	/** Installed, and what is on disk cannot be read as it was. */
	| "damaged"
	/**
	 * Installed, and written for an older extension API: installing it
	 * again does not help, its release for this DevHub's API does.
	 */
	| "older-api"
	/** Installed, and written for a newer extension API: DevHub's update does. */
	| "newer-api"
	/**
	 * Installed (in the lock) and not named in the settings: listed, never
	 * run, and no reason by itself to open the window at start.
	 */
	| "not-in-settings";

/**
 * Why a declared, enabled extension does not match what is installed, in a
 * few words (the UI's language), or `undefined` when it matches: not
 * installed, installed at another tag (`v0.7.0 → v0.9.0`), damaged, or
 * installed and not allowed. What DevHub's start checks
 * (`ExtensionService.mismatched`), what Settings ▸ Extensions lists first,
 * and what its Install / update all mends, one press for them all.
 */
export function extensionMismatch(
	row: Pick<
		ExtensionStatusWire,
		"state" | "enabled" | "version" | "installedTag"
	>,
): string | undefined {
	if (!row.enabled) return undefined;
	switch (row.state) {
		case "not-installed":
			return row.installedTag === undefined
				? "未インストール"
				: `${row.installedTag} → ${row.version}`;
		case "damaged":
			return "破損: 再インストールが必要";
		case "not-allowed":
			return "未許可";
		case "installed":
		case "older-api":
		case "newer-api":
		case "not-in-settings":
			return undefined;
	}
}

/**
 * Why a configured, enabled extension does not run, as one sentence (no
 * full stop), or `undefined` when it runs (`installed`) or is not enabled:
 * what `show_page` of it says and what the command line's entry of it
 * reads (`commandLineEntries`), so it is never silently missing there.
 */
export function extensionNotRunning(
	row: Pick<
		ExtensionStatusWire,
		| "repository"
		| "title"
		| "state"
		| "enabled"
		| "version"
		| "installedTag"
		| "problems"
	>,
): string | undefined {
	if (!row.enabled) return undefined;
	const name = row.title ?? row.repository;
	switch (row.state) {
		case "installed":
		case "not-in-settings":
			return undefined;
		case "not-installed":
			return row.installedTag === undefined
				? `${name} ${row.version} はインストールされていません`
				: `${name} ${row.version} はインストールされていません（インストール済みは ${row.installedTag}）`;
		case "not-allowed":
			return `${name} ${row.version} はインストール済みですが、まだ許可されていません`;
		case "damaged":
		case "older-api":
		case "newer-api":
			return `${name} ${row.version} を実行できません: ${row.problems.join("; ")}`;
	}
}

/**
 * One thing a part asks for, in words a person reads: a capability's
 * (`capability` its id, which a per-host grant names), a `node` flag or a
 * server it starts.
 */
export interface ExtensionAskItemWire {
	readonly text: string;
	readonly capability?: string;
}

/** One part's line of what a version asks for: its role and each thing it asks. */
export interface ExtensionAskWire {
	readonly role: string;
	readonly items: readonly ExtensionAskItemWire[];
}

/**
 * What an allowed extension's parts are doing, as the broker has them:
 * `idle` none started (each starts when used), `running` one is,
 * `failed` one died more often than the restart rule allows or is
 * restarting after a crash (`message` says which and how).
 */
export interface ExtensionRuntimeWire {
	readonly state: "idle" | "running" | "failed";
	readonly message?: string;
}

export interface ExtensionStatusWire {
	readonly repository: string;
	readonly state: ExtensionStateWire;
	/** The manifest's title, when it has been read. */
	readonly title?: string;
	/** The tag the settings name. */
	readonly version: string;
	/** The tag the lock holds, when it is not `version`. */
	readonly installedTag?: string;
	readonly enabled: boolean;
	/** What the installed version asks for: shown before Allow. */
	readonly asks?: readonly ExtensionAskWire[];
	/**
	 * What starts the installed version earlier than its first use (the
	 * manifest's `activation`: `startup`, `language:<id>`).
	 */
	readonly activation?: readonly string[];
	/** `installed` and enabled: what its parts are doing. */
	readonly runtime?: ExtensionRuntimeWire;
	/** Each a sentence: the manifest against the person's settings, a refusal. */
	readonly problems: readonly string[];
	/** A newer release's tag: "v1.3.0 available". */
	readonly available?: string;
	/** Why the update check could not answer. */
	readonly updateError?: string;
}

/** A tag just installed: what it asks for, before the person allows it. */
export interface ExtensionInstalledWire {
	readonly repository: string;
	readonly tag: string;
	readonly title: string;
	readonly asks: readonly ExtensionAskWire[];
}

/**
 * How a status read learns of newer releases: `known` asks nobody (only an
 * answer already had, so the rows come at once), `daily` asks GitHub when
 * the last answer is a day old, `now` asks it again now.
 */
export type UpdateAsk = "known" | "daily" | "now";

export interface ExtensionsSettingsApi {
	/** Every configured extension, its newer release asked as `updates` says. */
	status(updates: UpdateAsk): Promise<readonly ExtensionStatusWire[]>;
	/**
	 * Fetch `tag` of `repository` with the person's `gh`, verify, lock and
	 * unpack it; it does not run until allowed. Rejects with the refusal's
	 * own sentence.
	 */
	install(repository: string, tag: string): Promise<ExtensionInstalledWire>;
	/**
	 * The person allows the installed `tag` what it asks for: written to the
	 * lock, and the extension may run once the settings name `tag`.
	 */
	allow(
		repository: string,
		tag: string,
	): Promise<readonly ExtensionStatusWire[]>;
	/** A part that failed past the restart rule is started afresh. */
	retry(repository: string): Promise<readonly ExtensionStatusWire[]>;
}

export const EXTENSION_CHANNELS = {
	status: "devhub-settings:extensions-status",
	install: "devhub-settings:extensions-install",
	allow: "devhub-settings:extensions-allow",
	retry: "devhub-settings:extensions-retry",
} as const;
