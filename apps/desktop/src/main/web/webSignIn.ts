/**
 * Main's half of Settings → Phone (`ipc/web.ts`): the QR code a phone
 * reads to sign in to the page for a phone, and signing every phone out.
 *
 * Only the Settings window is answered — a code is shown on this machine,
 * to whoever is at it, and never made through the page (`webSessions.ts`).
 * The code goes in the address's fragment (`#signin=…`), which a browser
 * does not send in a request, so no proxy or log in front of DevHub sees it;
 * the page reads it and redeems it once.
 */

import type { IpcMainInvokeEvent, WebContents } from "electron";
import type { PageIpc } from "../pageIpc.js";
import qrcode from "qrcode-generator";
import type { WebConfig } from "../../model/config.js";
import {
	WEB_CHANNELS,
	type WebCodeWire,
	type WebResult,
	type WebStatusWire,
} from "../../ipc/web.js";
import type { WebSessions } from "./webSessions.js";

/** What Settings → Phone is drawn from, as DevHub runs now. */
export interface WebSignInState {
	readonly config: WebConfig;
	/** The server's address while it listens. */
	readonly listening?: { readonly host: string; readonly port: number };
	readonly sessions?: WebSessions;
	/** Why it did not start. */
	readonly problem?: string;
}

function loopback(host: string): boolean {
	return host === "localhost" || host === "::1" || host.startsWith("127.");
}

/**
 * The address the code opens: `[web] url`, or the server's own; with a
 * warning when a phone could not open it.
 */
export function pageAddress(
	config: WebConfig,
	listening: { readonly host: string; readonly port: number },
): { readonly url: string; readonly warning?: string } {
	if (config.url !== undefined) return { url: config.url.replace(/\/+$/, "") };
	const host = listening.host.includes(":")
		? `[${listening.host}]`
		: listening.host;
	const url = `http://${host}:${String(listening.port)}`;
	if (loopback(listening.host)) {
		return {
			url,
			warning:
				"This address opens only on this machine. With `tailscale serve`, set `[web] url` to its https://<machine>.<tailnet>.ts.net address.",
		};
	}
	if (listening.host === "0.0.0.0" || listening.host === "::") {
		return {
			url,
			warning:
				"DevHub listens on every address, so this one cannot be opened from a phone. Set `[web] url` to the address the phone uses.",
		};
	}
	return { url };
}

/** The QR code of `text`, a row of modules per string (`1` dark). */
export function qrModules(text: string): string[] {
	const code = qrcode(0, "M");
	code.addData(text, "Byte");
	code.make();
	const size = code.getModuleCount();
	const rows: string[] = [];
	for (let row = 0; row < size; row++) {
		let line = "";
		for (let column = 0; column < size; column++) {
			line += code.isDark(row, column) ? "1" : "0";
		}
		rows.push(line);
	}
	return rows;
}

export function webStatus(state: WebSignInState): WebStatusWire {
	const sessions = (state.sessions?.list() ?? []).map((each) => ({
		createdAt: each.createdAt,
		expiresAt: each.expiresAt,
	}));
	if (!state.config.enabled) {
		return { enabled: false, sessions };
	}
	if (state.listening === undefined || state.sessions === undefined) {
		return {
			enabled: true,
			problem: state.problem ?? "The page for a phone is not running.",
			sessions,
		};
	}
	const address = pageAddress(state.config, state.listening);
	const problem = address.warning ?? state.sessions.problem;
	return {
		enabled: true,
		listening: `${state.listening.host}:${String(state.listening.port)}`,
		url: address.url,
		...(problem === undefined ? {} : { problem }),
		sessions,
	};
}

export function showCode(state: WebSignInState): WebResult<WebCodeWire> {
	if (!state.config.enabled) {
		return {
			ok: false,
			reason:
				"The page for a phone is off. Set `[web] enabled = true` in settings.toml and restart DevHub.",
		};
	}
	if (state.listening === undefined || state.sessions === undefined) {
		return {
			ok: false,
			reason: state.problem ?? "The page for a phone is not running.",
		};
	}
	const address = pageAddress(state.config, state.listening);
	const { code, expiresAt } = state.sessions.mintCode();
	const url = `${address.url}/#signin=${code}`;
	return {
		ok: true,
		value: {
			url,
			expiresAt,
			modules: qrModules(url),
			...(address.warning === undefined ? {} : { warning: address.warning }),
		},
	};
}

function failed(error: unknown): { ok: false; reason: string } {
	return {
		ok: false,
		reason: error instanceof Error ? error.message : String(error),
	};
}

export function registerWebSignInIpc(options: {
	readonly pageIpc: Pick<PageIpc, "handle">;
	readonly settingsPage: () => WebContents | undefined;
	readonly state: () => WebSignInState;
}): void {
	const manage = <T>(channel: string, work: () => T) =>
		options.pageIpc.handle(channel, (event: IpcMainInvokeEvent) => {
			const settings = options.settingsPage();
			if (settings === undefined || event.sender !== settings)
				throw new Error("only the Settings window signs a phone in");
			return work();
		});
	manage(WEB_CHANNELS.status, () => webStatus(options.state()));
	manage(WEB_CHANNELS.showCode, () => {
		try {
			return showCode(options.state());
		} catch (error) {
			return failed(error);
		}
	});
	manage(WEB_CHANNELS.signOutAll, (): WebResult<WebStatusWire> => {
		const state = options.state();
		try {
			state.sessions?.endAll();
			return { ok: true, value: webStatus(state) };
		} catch (error) {
			return failed(error);
		}
	});
}
