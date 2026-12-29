/**
 * Settings → Phone: signing a phone in to DevHub's page for a phone
 * (`docs/web-ui.md`, `main/web/webSignIn.ts`). The window asks for a QR
 * code — a one-time sign-in code in the page's address — and can sign every
 * phone out. Nothing on the page itself can make a code. The page is turned
 * on and off by its setting; what is answered here is as of the settings last
 * accepted.
 */

import { type Bridge, call, family, nothing, state } from "./calls.js";
import { DAY_MS } from "../model/clock.js";

/** One phone's sign-in: when it signed in, when it ends (ms). */
export interface PhoneSignInWire {
	readonly createdAt: number;
	readonly expiresAt: number;
}

export interface WebStatusWire {
	/** `[web] enabled`. */
	readonly enabled: boolean;
	/** What it opens while it is on: where it answers, and who gets in. */
	readonly opens: string;
	/** Each `address:port` the server listens on; absent while it does on none. */
	readonly listening?: readonly string[];
	/** What the code opens; absent while it listens on no address. */
	readonly url?: string;
	/** Why it does not work, or a phone may not reach it, in a sentence. */
	readonly problem?: string;
	/** The phones signed in. */
	readonly sessions: readonly PhoneSignInWire[];
}

/** How long a phone that signed in stays so. */
export const SESSION_MS = 7 * DAY_MS;
/** How long a code shown in the window may be read. */
export const CODE_MS = 5 * 60 * 1000;

export interface WebCodeWire {
	/** The address with the code, as the QR code holds it. */
	readonly url: string;
	/** The address of the page it opens (`WebStatusWire.url` as it was made). */
	readonly page: string;
	/** When the code stops being good (ms since the epoch). */
	readonly expiresAt: number;
	/** The QR code's modules, a row per string, `1` dark. */
	readonly modules: readonly string[];
}

export const WEB_SIGN_IN_CALLS = family(
	"webSignIn",
	{
		/** How the page for a phone stands, and who is signed in. */
		onStatus: state<WebStatusWire>(),
		/** A new code; refused with why the page is not served. */
		showCode: call<() => WebCodeWire>({ heard: nothing }),
		signOutAll: call<() => void>({ heard: nothing }),
	},
	"settings",
);

/** Phone sign-in as the Settings page reaches it: `window.devhubSettings.web`. */
export type WebSignInApi = Bridge<typeof WEB_SIGN_IN_CALLS>;
