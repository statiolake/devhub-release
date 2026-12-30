/**
 * The Settings window's シークレット page as it crosses between main and
 * the page (`docs/secrets.md`, "The Settings page"): what DevHub remembers,
 * and registering, replacing and removing it. Main decides
 * (`main/secrets/secretDesk.ts`).
 *
 * A value goes one way, from the page to main, once (`save`). Nothing here
 * that main sends has a value, its length, or anything made from one.
 */

import type { KeyFile } from "../model/keyFile.js";
import type { Login } from "../model/login.js";
import type { Readout } from "../model/appError.js";
import { type Bridge, call, family, nothing, state } from "./calls.js";
import { kinds, listOf, type Taken, takes, text } from "./takes.js";

/** Also the group it is listed in. */
export type SecretRowKindWire =
	/** An API key, or any other value the settings name. */
	| "key"
	/** A password for a site or an ssh host. */
	| "login"
	/** An SSH key file's passphrase. */
	| "passphrase"
	/** Something kept in 1Password: shown, and edited there. */
	| "onepassword";

export interface SecretRowWire {
	/** What names it, here and in the settings: a reference, or a 1Password vault. */
	readonly ref: string;
	readonly kind: SecretRowKindWire;
	/** What it is called, short: `OPENAI_API_KEY`, a site, a key file. */
	readonly title: string;
	/** What tells it from another of that title: `プロファイル「Codex」`. */
	readonly note?: string;
	/** Each place the settings, or an open Agent, use it at, in words. */
	readonly uses: readonly string[];
	/** Why nothing uses it now, when nothing does. */
	readonly unused?: string;
	/** What does not work without it, each a clause (`withoutWords`). */
	readonly without: readonly string[];
	/** For 1Password, DevHub does not ask. */
	readonly stored: boolean;
	/** Epoch ms; absent: not known. */
	readonly lastUsed?: number;
	readonly login?: Login;
	readonly keyFiles?: readonly KeyFile[];
	/** Where the person makes one of these: the Console, for a Claude API key. */
	readonly makeAt?: { readonly label: string; readonly url: string };
	/** Why its value cannot be typed here, when it cannot. */
	readonly fixed?: string;
	readonly removable: boolean;
}

export interface SecretsWire {
	readonly store: string;
	readonly rows: readonly SecretRowWire[];
	/**
	 * What the person was sent here to register: the row at `ref`, or a new
	 * secret (`register_secret`) when there is none. `serial` tells one
	 * sending from the next. Absent: they came by themselves.
	 */
	readonly asked?: { readonly serial: number; readonly ref?: string };
	/** A record of DevHub's that could not be read, in words. */
	readonly problem?: string;
}

/** What the person typed, once: the one message that carries a value. */
const secretSave = kinds("kind", {
	/** Registered, or typed again. */
	row: { ref: text, value: text },
	/** At a reference nothing is at. */
	key: { ref: text, value: text },
	/** A new login. `site`: an origin, or an ssh host as `ssh://<host>`. */
	login: { site: text, user: text, hints: listOf(text), value: text },
	/** A key file's passphrase, kept only when it opens the key. */
	passphrase: { file: text, value: text },
});
export type SecretSaveWire = Taken<typeof secretSave>;

export const SECRET_CALLS = family(
	"secrets",
	{
		onSecrets: state<Readout<SecretsWire>>(),
		readAgain: call<() => void>({ heard: nothing }),
		/**
		 * The reference it is at. Refused in words when it cannot be kept; nothing of
		 * the value is in them.
		 */
		save: call<(request: SecretSaveWire) => string>({
			heard: takes(["request", secretSave]),
		}),
		remove: call<(ref: string) => void>({ heard: takes(["ref", text]) }),
		/** Go to the row for `ref`, from another section. */
		register: call<(ref: string) => void>({ heard: takes(["ref", text]) }),
		/** `asked` is put away, unregistered. */
		dismiss: call<() => void>({ heard: nothing }),
		/** `SECRET_QUESTION_CALLS.readApiKeyAgain`, from Settings. */
		readApiKeyAgain: call<() => void>({ heard: nothing }),
		/** `makeAt`, in the browser. */
		openMakeAt: call<(ref: string) => void>({ heard: takes(["ref", text]) }),
	},
	"settings",
);

export type SecretsSettingsApi = Bridge<typeof SECRET_CALLS>;
