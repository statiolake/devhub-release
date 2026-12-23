/**
 * The Settings window's contract with the main process.
 *
 * The settings cross it as they are (`Config`), but for the keys the file
 * gives as plain text, which are masked (`maskConfig`). What the page sends is
 * never the settings but the change it means (`SettingsChange`), which main
 * makes to them as they are by then and answers with how they stand.
 *
 * Changing the tmux socket is the one setting that is not just a value in a
 * file: DevHub's terminal sessions live on that socket, so moving to another
 * one moves them. It therefore has a contract of its own — look at the socket
 * being asked for (`socketPreflight`), then migrate onto it (`socketApply`) —
 * rather than being an ordinary change.
 */

import type { AvailableTheme } from "../model/themes/theme.js";
import type { ChangedEntry } from "../model/configPermissions.js";
import type { SocketPreflight } from "../model/socketPreflight.js";
import type { SettingsChange, SettingsEdit } from "../model/settingsChange.js";
import type { Config } from "../model/config.js";
import type { ConfigDiagnostic } from "../model/configError.js";
import { type MachineNames } from "../model/machineName.js";
import type { AppErrorWire, Readout } from "./failure.js";
import { type Bridge, call, family, nothing, push, state } from "./calls.js";
import {
	anything,
	flag,
	either,
	kindsOf,
	listOf,
	optional,
	record,
	type Take,
	takes,
	whole,
	text,
} from "./takes.js";
import type { ExtensionsSettingsApi } from "./extensions.js";
import type { SecretsSettingsApi } from "./secrets.js";
import type { TrustSettingsApi } from "./trust.js";
import type { WebSignInApi } from "./web.js";
import type { KeyStateWire } from "./appShell.js";
import type { VoiceSetupApi } from "./voice.js";
import type { TomlPath } from "../model/tomlPath.js";

/**
 * How a configured runtime was looked for. It travels with the failure because
 * "unavailable" on its own is the least useful thing DevHub can say about a
 * missing executable: it names neither the tool nor the search that failed, so
 * a person cannot tell a typo from a PATH that never reached their Homebrew.
 */
export type SettingsRuntimeLookupWire =
	/** A command name, searched for in these absolute PATH directories, in order. */
	| { readonly kind: "path"; readonly directories: readonly string[] }
	/** An absolute or `~` path, which names its own single location. */
	| { readonly kind: "explicit"; readonly path: string };

export interface SettingsUnavailableRuntimeWire {
	readonly kind: "unavailable";
	/** The configured value, verbatim: a command name or a path. */
	readonly configured: string;
	readonly lookup: SettingsRuntimeLookupWire;
	/** The machine the search ran on (`Runtime.names`). Absent for this Mac. */
	readonly machine?: MachineNames;
}

export type SettingsResolvedRuntimeWire =
	| { readonly kind: "absolute_path"; readonly value: string }
	| { readonly kind: "command_name"; readonly value: string }
	| SettingsUnavailableRuntimeWire;

export interface SettingsResolvedRuntimeConfigWire {
	readonly shell: SettingsResolvedRuntimeWire;
	readonly git: SettingsResolvedRuntimeWire;
	/** The 1Password CLI: optional, so not in `SettingsRuntimeHealthWire`. */
	readonly op: SettingsResolvedRuntimeWire;
	readonly tmux: SettingsResolvedRuntimeWire;
}

export type SettingsRuntimeHealthValueWire =
	| "starting"
	| "healthy"
	| "degraded"
	| "unavailable"
	| "failed";

export interface SettingsRuntimeHealthWire {
	readonly shell: SettingsRuntimeHealthValueWire;
	readonly git: SettingsRuntimeHealthValueWire;
	readonly tmux: SettingsRuntimeHealthValueWire;
	readonly inspectionAvailable: boolean;
}

export interface SettingsRuntimeWire {
	readonly resolved: SettingsResolvedRuntimeConfigWire;
	/** The command of each `[[agent_profiles]]`, looked up on this machine as `resolved` is; by the profile's id. */
	readonly agentPrograms: Readonly<Record<string, SettingsResolvedRuntimeWire>>;
	readonly health: SettingsRuntimeHealthWire;
	/**
	 * What became of the login-shell environment import, in a sentence.
	 *
	 * It lives beside the resolutions rather than beside the checkbox that
	 * controls it because it is the same fact: this is the environment every
	 * lookup above was made in. An import that failed and a PATH that is missing
	 * the user's Homebrew are one story, and reading them apart is how a person
	 * concludes DevHub simply cannot find tmux.
	 */
	readonly loginEnvironment: string;
	/** `[claude]`'s first API key, never the key; absent: none is named, or it is not known yet. */
	readonly claudeApiKey?: KeyStateWire;
}

/** How the run before this one ended. */
export type PreviousExit = "clean" | "unclean" | "unknown";

export interface SettingsDiagnosticsWire {
	readonly sessionId: string;
	readonly logDirectory: string;
	readonly previousExit: PreviousExit;
}

/** What is wrong with the file, as the model says it, for the page. */
export type SettingsDiagnosticWire = ConfigDiagnostic;

export interface SettingsSnapshotWire {
	readonly config: Config;
	readonly runtime: SettingsRuntimeWire;
	readonly diagnostics: SettingsDiagnosticsWire;
	/** The last external read that did not parse, if the file is broken now. */
	readonly diagnostic?: SettingsDiagnosticWire;
	/**
	 * The entries of the file DevHub runs without, each with its key and why;
	 * every other entry is in `config`. A change leaves them in the file as they
	 * are, unless it gives one a value or is a `deleteLeftOut` of it.
	 */
	readonly leftOut: readonly SettingsDiagnosticWire[];
	/** The settings files by names DevHub no longer reads, by path (`RETIRED_CONFIG_FILES`). */
	readonly unreadFiles: readonly string[];
	/** The permissions that would allow more at their defaults: what each is and what it becomes. */
	readonly loosens: readonly ChangedEntry[];
	/** What the person made that a reset deletes, a profile say: its key and what it is called. */
	readonly made: readonly ChangedEntry[];
	/**
	 * A change to the file made outside DevHub that waits for the person's
	 * answer (`RunningSettings.pending`): the revision of the file it is the
	 * diff of, and the diff in lines. `config` is still what DevHub runs on.
	 */
	readonly pending?: SettingsPendingWire;
}

export interface SettingsPendingWire {
	readonly revision: string;
	readonly lines: readonly string[];
}

/** A place in the settings file, as the page was sent it. */
const place: Take<TomlPath> = listOf(
	either("a key or a place in a list", text, whole),
);

/** A name in the settings, down to what a change is of (`Place`). */
const at = listOf(
	either("a key or an entry of a list", text, record({ entry: text })),
);

/** What is changed, as main takes it. A `value` is the settings' to check (`ConfigStore.change`). */
const settingsChange = kindsOf<SettingsChange, "kind">("kind", {
	edit: {
		edits: listOf(
			kindsOf<SettingsEdit, "kind">("kind", {
				set: { at, value: anything },
				remove: { at },
				add: { at, value: anything, before: optional(text) },
				move: { at, before: optional(text) },
			}),
		),
	},
	reset: { rows: listOf(text) },
	deleteLeftOut: { path: place },
	writeInForce: { path: place },
});

export type SettingsSnapshot = SettingsSnapshotWire;

/**
 * The settings as they were read. Of two readings, the one with the greater
 * `revision` is the later: an answer and what is told unasked may pass each
 * other.
 */
export type SettingsRead = Readout<SettingsSnapshot> & {
	readonly revision: number;
};

/** What became of what the page asked: how the settings stand after it, and why it was not done, if it was not. */
export type SettingsAnswer = SettingsRead & {
	readonly refused?: AppErrorWire;
};

export interface SettingsThemesWire {
	readonly available: readonly AvailableTheme[];
	/** Worn for this session only (Theme: Preview…), if anything. */
	readonly temporary?: string;
}

/** What the Settings window asks of its own file, and is told of it. */
export const SETTINGS_CALLS = family(
	"settings",
	{
		/** What the window shows. */
		onSnapshot: state<SettingsRead>(),
		/** Make one change to the settings; the ones asked for after it are made after it. */
		change: call<(change: SettingsChange) => SettingsAnswer>({
			heard: takes(["change", settingsChange]),
		}),
		reload: call<() => SettingsAnswer>({ heard: nothing }),
		/**
		 * Apply the change to the file that waits (`SettingsSnapshotWire.pending`),
		 * as the diff of `revision` showed it. A file changed since is not
		 * applied: the answer asks again, with its own diff.
		 */
		acceptPending: call<(revision: string) => SettingsAnswer>({
			heard: takes(["revision", text]),
		}),
		/** The settings, read again. */
		recheck: call<() => SettingsAnswer>({ heard: nothing }),
		openLogFolder: call<() => void>({ heard: nothing }),
		copyDiagnostics: call<() => void>({ heard: nothing }),
		socketPreflight: call<(socketName: string) => SocketPreflight>({
			heard: takes(["socketName", text]),
		}),
		socketApply: call<(socketName: string) => SettingsAnswer>({
			heard: takes(["socketName", text]),
		}),
		/**
		 * The keyboard screen begins or ends recording keys: while it records,
		 * every key is the page's, a chord's too (`KeySurface.recordsKeys`).
		 */
		recordKeys: call<(recording: boolean) => void>({
			heard: takes(["recording", flag]),
		}),
		close: call<() => void>({ heard: nothing }),
		/** The window was asked to close and stays: a change made in it is not saved. */
		stays: call<() => void>({ heard: nothing }),
		/** Main asks the open window to show a place (`settingsPlace`). */
		onShowSection: push<string>(),
		themes: call<() => SettingsThemesWire>({ heard: nothing }),
	},
	"settings",
);

/** The surface the preload puts on `window.devhubSettings`. */
export interface SettingsApi extends Bridge<typeof SETTINGS_CALLS> {
	/** Voice input: turned on and off, and its models (`ipc/voice.ts`). */
	readonly voice: VoiceSetupApi;
	/** Phone: the sign-in QR code for the page for a phone (`ipc/web.ts`). */
	readonly web: WebSignInApi;
	/** Trust: the decisions remembered, and revoking them (`ipc/trust.ts`). */
	readonly trust: TrustSettingsApi;
	/** シークレット: what DevHub remembers, never a value (`ipc/secrets.ts`). */
	readonly secrets: SecretsSettingsApi;
	/** Extensions: what is installed, installing, allowing and retrying (`ipc/extensions.ts`). */
	readonly extensions: ExtensionsSettingsApi;
}
