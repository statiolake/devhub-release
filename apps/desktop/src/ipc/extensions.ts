/**
 * What the settings window shows about extensions, and asks main to do
 * (`docs/editor-extensions.md`, "Packaging, versions, updates"). Main
 * decides (`main/extensions/service.ts`); these are only what it shows.
 */

export type ExtensionStateWire =
	/** Its configured version is locked and unpacked. */
	| "installed"
	/** Configured, and its version is not installed (yet). */
	| "not-installed"
	/** Installed, and what is on disk cannot be read as it was. */
	| "damaged"
	/**
	 * Installed, and written for another extension API: installing it again
	 * does not help, a release for this DevHub's API does.
	 */
	| "other-api";

export interface ExtensionStatusWire {
	readonly repository: string;
	readonly state: ExtensionStateWire;
	/** The manifest's title, when it has been read. */
	readonly title?: string;
	/** The tag the settings name. */
	readonly version: string;
	readonly enabled: boolean;
	/** Each a sentence: the manifest against the person's settings, a refusal. */
	readonly problems: readonly string[];
	/** A newer release's tag: "v1.3.0 available". */
	readonly available?: string;
	/** Why the update check could not answer. */
	readonly updateError?: string;
}

export interface ExtensionsSettingsApi {
	/** Every configured extension; `refresh` asks GitHub again now. */
	status(refresh: boolean): Promise<readonly ExtensionStatusWire[]>;
	/**
	 * Fetch `tag` of `repository` with the person's `gh`, lock it and unpack
	 * it. Rejects with the refusal's own sentence.
	 */
	install(
		repository: string,
		tag: string,
	): Promise<readonly ExtensionStatusWire[]>;
}

export const EXTENSION_CHANNELS = {
	status: "devhub-settings:extensions-status",
	install: "devhub-settings:extensions-install",
} as const;
