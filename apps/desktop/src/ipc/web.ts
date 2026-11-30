/**
 * Settings → Phone: signing a phone in to DevHub's page for a phone
 * (`docs/web-ui.md`, `main/web/webSignIn.ts`). The window asks for a QR
 * code — a one-time sign-in code in the page's address — and can sign every
 * phone out. Nothing on the page itself can make a code.
 */

export const WEB_CHANNELS = {
	status: "devhub-web:status",
	showCode: "devhub-web:show-code",
	signOutAll: "devhub-web:sign-out-all",
} as const;

export type WebResult<T> =
	| { readonly ok: true; readonly value: T }
	| { readonly ok: false; readonly reason: string };

export interface WebStatusWire {
	/** `[web] enabled`. */
	readonly enabled: boolean;
	/** `host:port` while the server listens. */
	readonly listening?: string;
	/** What the code opens. */
	readonly url?: string;
	/** Why it does not work, or a phone may not reach it, in a sentence. */
	readonly problem?: string;
	/** The phones signed in: when each signed in, when it ends (ms). */
	readonly sessions: readonly {
		readonly createdAt: number;
		readonly expiresAt: number;
	}[];
}

export interface WebCodeWire {
	/** The address with the code, as the QR code holds it. */
	readonly url: string;
	/** When the code stops being good (ms since the epoch). */
	readonly expiresAt: number;
	/** The QR code's modules, a row per string, `1` dark. */
	readonly modules: readonly string[];
	/** A phone may not reach this address: why, and what to set. */
	readonly warning?: string;
}

export interface WebSignInApi {
	status(): Promise<WebStatusWire>;
	showCode(): Promise<WebResult<WebCodeWire>>;
	signOutAll(): Promise<WebResult<WebStatusWire>>;
}
