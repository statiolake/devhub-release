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
	 * Installed, and written for another extension API: installing it again
	 * does not help, a release for this DevHub's API does.
	 */
	| "other-api"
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
		case "other-api":
		case "not-in-settings":
			return undefined;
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
	/**
	 * Where the installed version places its page, when it has one: a `side`
	 * page's presence (`[extensions."o/r"] page`) is the person's to set.
	 */
	readonly pagePlacement?: "side" | "editor";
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

export interface ExtensionsSettingsApi {
	/** Every configured extension; `refresh` asks GitHub again now. */
	status(refresh: boolean): Promise<readonly ExtensionStatusWire[]>;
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
