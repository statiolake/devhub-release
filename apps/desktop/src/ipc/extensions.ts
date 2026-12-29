/**
 * What the settings window shows about extensions, and asks main to do
 * (`docs/extensions.md`, "Packaging, versions, updates"). Main
 * decides (`main/extensions/service.ts`) and runs what is pressed
 * (`main/extensions/presses.ts`); these are only what it shows.
 * Nothing is installed, allowed or updated but by a press here.
 */

import type { ExtensionNeed } from "../model/extensionStanding.js";
import type {
	ExtensionAsk,
	ExtensionStatus,
} from "../model/extensions/status.js";
import { type Bridge, call, family, nothing, state } from "./calls.js";
import type { Readout } from "../model/appError.js";
import {
	flag,
	kindsOf,
	listOf,
	optional,
	record,
	takes,
	text,
} from "./takes.js";
import type { ExtensionRelease } from "../model/extensions/manifest.js";

/** A tag just installed: what it asks for, before the person allows it. */
export interface ExtensionInstalledWire extends ExtensionRelease {
	readonly title: string;
	readonly asks: readonly ExtensionAsk[];
}

interface VersionPress {
	readonly tag: string;
	/** Newer than the settings name: they name it once it is allowed. */
	readonly newer?: boolean;
}

/** What the person presses on one extension; `tag` is the version they were shown. */
export type ExtensionPress =
	/** As the settings name it: installed where it is not, and allowed. */
	| { readonly kind: "match"; readonly tag: string }
	/** Fetched, verified, locked and unpacked; it runs only once allowed. */
	| ({ readonly kind: "install" } & VersionPress)
	/** Allowed what it asks for. */
	| ({ readonly kind: "allow" } & VersionPress)
	/** A part that failed past the restart rule is started afresh. */
	| { readonly kind: "restart" };

/** A press, and the extension it is on. */
export interface PressOf {
	readonly repository: string;
	readonly press: ExtensionPress;
}

/** What a press does, one after another. */
export type ExtensionStep = ExtensionNeed | "restart";

/** How far a press is. */
export type ExtensionPressedWire = { readonly press: ExtensionPress } & (
	| {
			/** `waiting`: for the presses before it. `done`: said while others of the same press go on. */
			readonly stands: "waiting" | "done";
	  }
	| {
			readonly stands: "working";
			readonly step: ExtensionStep;
	  }
	| { readonly stands: "failed"; readonly reason: string }
	/** Installed by it, and waits to be allowed what it asks for. */
	| ({ readonly stands: "asks" } & Pick<
			ExtensionInstalledWire,
			"title" | "asks"
	  >)
);

/** Whether a press is not over: it waits for the ones before it, or works. */
export const isUnderWay = (
	pressed: ExtensionPressedWire | undefined,
): boolean => pressed?.stands === "waiting" || pressed?.stands === "working";

/** The extensions, and what was pressed on them that is not over, by repository. */
export interface ExtensionsWire {
	readonly rows: readonly ExtensionStatus[];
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
