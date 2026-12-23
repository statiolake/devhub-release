/**
 * What the settings window shows about extensions, and asks main to do
 * (`docs/extensions.md`, "Packaging, versions, updates"). Main
 * decides (`main/extensions/service.ts`) and runs what is pressed
 * (`main/extensions/presses.ts`); these are only what it shows.
 * Nothing is installed, allowed or updated but by a press here.
 */

import { type Bridge, call, family, nothing, state } from "./calls.js";
import type { Readout } from "./failure.js";
import {
	flag,
	kindsOf,
	listOf,
	optional,
	record,
	takes,
	text,
} from "./takes.js";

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
	 * Installed and allowed, and it takes what an enabled extension before it
	 * in the settings has (`extensionConflict`): it does not run.
	 */
	| "conflicting"
	/**
	 * Installed (in the lock) and not named in the settings: listed, never
	 * run, and no reason by itself to open the window at start.
	 */
	| "not-in-settings";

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

/** What the person presses on one extension; `tag` is the version they were shown. */
export type ExtensionPress =
	/** As the settings name it: installed where it is not, and allowed. */
	| { readonly kind: "match"; readonly tag: string }
	/** Fetched, verified, locked and unpacked; it runs only once allowed. */
	| {
			readonly kind: "install";
			readonly tag: string;
			/** Newer than the settings name: they name it once it is allowed. */
			readonly newer?: boolean;
	  }
	/** Allowed what it asks for. */
	| {
			readonly kind: "allow";
			readonly tag: string;
			readonly newer?: boolean;
	  }
	/** A part that failed past the restart rule is started afresh. */
	| { readonly kind: "restart" };

/** A press, and the extension it is on. */
export interface PressOf {
	readonly repository: string;
	readonly press: ExtensionPress;
}

/** How far a press is. */
export type ExtensionPressedWire = { readonly press: ExtensionPress } & (
	| {
			/** `waiting`: for the presses before it. `done`: said while others of the same press go on. */
			readonly stands: "waiting" | "done";
	  }
	| {
			readonly stands: "working";
			readonly step: "install" | "allow" | "restart";
	  }
	| { readonly stands: "failed"; readonly reason: string }
	/** Installed by it, and waits to be allowed what it asks for. */
	| {
			readonly stands: "asks";
			readonly title: string;
			readonly asks: readonly ExtensionAskWire[];
	  }
);

/** The extensions, and what was pressed on them that is not over, by repository. */
export interface ExtensionsWire {
	readonly rows: readonly ExtensionStatusWire[];
	readonly pressed: Readonly<Record<string, ExtensionPressedWire>>;
}

/**
 * How a status read learns of newer releases: `known` asks nobody (only an
 * answer already had, so the rows come at once), `daily` asks GitHub when
 * the last answer is a day old, `now` asks it again now.
 */
export type UpdateAsk = "known" | "daily" | "now";

const press = kindsOf<ExtensionPress, "kind">("kind", {
	match: { tag: text },
	install: { tag: text, newer: optional(flag) },
	allow: { tag: text, newer: optional(flag) },
	restart: {},
});

export const EXTENSION_CALLS = family(
	"extensions",
	{
		/** How the extensions stand, or why they cannot be read. */
		onExtensions: state<Readout<ExtensionsWire>>(),
		/** Read them again, and ask GitHub for newer releases now. */
		look: call<() => void>({ heard: nothing }),
		/**
		 * Do these, in order: taken at once, and told as they go
		 * (`ExtensionsWire.pressed`). Refused while one is still at the last.
		 */
		press: call<(presses: readonly PressOf[]) => void>({
			heard: takes(["presses", listOf(record({ repository: text, press }))]),
		}),
		/** What was pressed on it and is over, or waits to be allowed, is put away. */
		putAway: call<(repository: string) => void>({
			heard: takes(["repository", text]),
		}),
	},
	"settings",
);

/** The extensions as the Settings page reaches them: `window.devhubSettings.extensions`. */
export type ExtensionsSettingsApi = Bridge<typeof EXTENSION_CALLS>;
