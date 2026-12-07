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
	| "other-api";

/** One part's line of what a version asks for: its role and each thing it asks. */
export interface ExtensionAskWire {
	readonly role: string;
	readonly items: readonly string[];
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
