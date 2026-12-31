/**
 * What the settings window shows about extensions, and asks main to do
 * (`docs/extensions.md`, "Packaging, versions, updates"). Nothing is installed,
 * allowed or updated but by a press here.
 */

import type { ExtensionKey } from "../model/extensionKey.js";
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
	extensionKey,
} from "./takes.js";
import type { ExtensionRelease } from "../model/extensions/manifest.js";

export interface ExtensionInstalledWire extends ExtensionRelease {
	readonly title: string;
	readonly asks: readonly ExtensionAsk[];
}

interface VersionPress {
	readonly tag: string;
	/** Newer than the settings name: they name it once it is allowed. */
	readonly newer?: boolean;
}

/** `tag` is the version they were shown. */
export type ExtensionPress =
	/** As the settings name it: installed where it is not, and allowed. */
	| { readonly kind: "match"; readonly tag: string }
	/** Fetched, verified, locked and unpacked; it runs only once allowed. */
	| ({ readonly kind: "install" } & VersionPress)
	| ({ readonly kind: "allow" } & VersionPress)
	| { readonly kind: "restart" };

export interface PressOf {
	readonly repository: ExtensionKey;
	readonly press: ExtensionPress;
}

export type ExtensionStep = ExtensionNeed | "restart";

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

export const isUnderWay = (
	pressed: ExtensionPressedWire | undefined,
): boolean => pressed?.stands === "waiting" || pressed?.stands === "working";

/** `pressed`: what was pressed that is not over, by repository. */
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
		onExtensions: state<Readout<ExtensionsWire>>(),
		/** Read them again, and ask GitHub for newer releases now. */
		look: call<() => void>({ heard: nothing }),
		/**
		 * Do these, in order: taken at once, and told as they go
		 * (`ExtensionsWire.pressed`). Refused while one is still at the last.
		 */
		press: call<(presses: readonly PressOf[]) => void>({
			heard: takes([
				"presses",
				listOf(record({ repository: extensionKey, press })),
			]),
		}),
		/** What was pressed on it and is over, or waits to be allowed, is put away. */
		putAway: call<(repository: ExtensionKey) => void>({
			heard: takes(["repository", extensionKey]),
		}),
	},
	"settings",
);

export type ExtensionsSettingsApi = Bridge<typeof EXTENSION_CALLS>;
